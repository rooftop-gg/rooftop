/** Voice messages: hold to record. */
import { HOLD_TO_RECORD_MS, shouldCancelVoiceSlide } from '../../../../shared/mobile-gestures'
import { textButton } from '../../buttons'
import { voiceNoteFileName, formatVoiceDuration, VOICE_NOTE_MAX_SECS } from '../../../../shared/bookmarks'
import { syncIosAudioSession } from '../../runtime/sounds'
import { prepareCaptureSession } from '../../runtime/voice/audio'
import { t } from '../../words'
import { make, net, voice } from '../core'
import '../shell'
import { mainView, reportError, sendStaged, showNoticeToast, stage, talkViews, tr, whereKey, paintBars,
} from '../index'
import type { Composer } from './composer'
import type { Where } from './talk-view'

// ---- Async Voice Messages (Hold-to-Record + Slide-to-Cancel + Tap-to-Record) ----
let voiceRec: MediaRecorder | null = null
let voiceRecStream: MediaStream | null = null
let voiceRecChunks: Blob[] = []
let voiceRecTimer: ReturnType<typeof setInterval> | null = null
let voiceRecStartedAt = 0
let voiceRecMime = 'audio/webm'
let voiceRecExt = 'webm'
let voiceRecDiscarded = false
let voiceRecStarting = false
let voiceRecPendingStop: 'send' | 'cancel' | null = null
let voiceHoldPointerId: number | null = null
let voiceHoldStartX = 0
let voiceHoldTimer: ReturnType<typeof setTimeout> | null = null
let voiceHoldActive = false
let voiceHoldCancelled = false
let voiceSkipNextClick = false
let voiceHoldHintEl: HTMLElement | null = null
/** Where the voice message being recorded was started: it goes to that conversation or to no one, and leaving it cancels it. */
let voiceRecFor: { say: Composer; where: Where } | null = null
/** One is being recorded in another conversation: there is one microphone. */
export const recordingElsewhere = (say: Composer): boolean => !!voiceRecFor && voiceRecFor.say !== say
/** What the button of a voice message says while another conversation records one. */
export const recordingNow = (): string => tr('Enregistrement', 'Recording')
function recordFor(next: typeof voiceRecFor): void {
  voiceRecFor = next
  paintBars()
}

function pickVoiceNoteFormat(): { mime: string; ext: string } {
  if (typeof MediaRecorder === 'undefined') return { mime: 'audio/webm', ext: 'webm' }
  const candidates: Array<{ mime: string; ext: string }> = [
    { mime: 'audio/webm;codecs=opus', ext: 'webm' },
    { mime: 'audio/ogg;codecs=opus', ext: 'ogg' },
    { mime: 'audio/webm', ext: 'webm' },
    { mime: 'audio/mp4', ext: 'm4a' },
  ]
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.mime)) return c
    } catch { /* ignore */ }
  }
  return { mime: '', ext: 'webm' }
}

function cleanupVoiceRecorder(): void {
  if (voiceRecTimer) { clearInterval(voiceRecTimer); voiceRecTimer = null }
  if (voiceRecStream) {
    for (const trk of voiceRecStream.getTracks()) trk.stop()
    voiceRecStream = null
  }
  voiceRec = null
  voiceRecChunks = []
  voiceRecStartedAt = 0
  voiceRecStarting = false
  voiceRecPendingStop = null
  voiceHoldHintEl = null
  if (voiceRecFor) {
    const { form, recording } = voiceRecFor.say
    form.classList.remove('recording', 'voice-hold-cancel')
    recording.hidden = true
    recording.classList.remove('hold-mode', 'slide-cancel')
    recording.replaceChildren()
    recordFor(null)
  }
  syncIosAudioSession(Boolean(voice.channel || voice.call))
}

function stopVoiceRecorder(send: boolean): void {
  if (voiceRecStarting && !voiceRec) {
    voiceRecPendingStop = send ? 'send' : 'cancel'
    return
  }
  const rec = voiceRec
  if (!rec) { cleanupVoiceRecorder(); return }
  // Stopped already, by a first press: what was decided then is on its way.
  if (rec.state === 'inactive') return
  voiceRecDiscarded = !send
  try { rec.stop() } catch { cleanupVoiceRecorder() }
}

/** Its conversation leaves the screen: what was being recorded there goes to no one, and it is said. */
export function dropVoiceNote(say: Composer): void {
  if (voiceRecFor?.say !== say || voiceRecPendingStop || voiceRec?.state === 'inactive') return
  stopVoiceRecorder(false)
  showNoticeToast(tr('Message vocal annulé', 'Voice message canceled'))
}
/** Signed out: nothing is said, and one that had just been stopped to be sent does not leave either. */
export function forgetVoiceNote(): void {
  stopVoiceRecorder(false)
  voiceRecDiscarded = true
}
/** The main view, painted: another conversation there, or its field out of sight, is leaving the one being recorded for. */
export function syncVoiceNote(): void {
  if (voiceRecFor?.say !== mainView.say) return
  const [from, now] = [voiceRecFor.where, mainView.where()]
  if (whereKey(from) !== whereKey(now) || (from.channel && from.base !== now.base) || !mainView.say.form.checkVisibility()) dropVoiceNote(mainView.say)
}

export async function startVoiceRecorder(say: Composer, holdMode = false): Promise<void> {
  if (voiceRec || voiceRecStarting || !talkViews.has(say.view)) return
  const where = say.view.where()
  if (!whereKey(where)) return
  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    showNoticeToast(tr('Enregistrement vocal non supporté par ce navigateur', 'Voice recording is not supported in this browser'))
    return
  }
  voiceRecStarting = true
  voiceRecPendingStop = null
  recordFor({ say, where })
  let stream: MediaStream
  try {
    prepareCaptureSession()
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch (err) {
    voiceRecStarting = false
    voiceRecPendingStop = null
    recordFor(null)
    syncIosAudioSession(Boolean(voice.channel || voice.call))
    reportError('voice_note_mic', err instanceof Error ? err.message : String(err))
    showNoticeToast(tr('Impossible d’accéder au microphone', 'Unable to access microphone'))
    return
  }
  if (voiceRecPendingStop) {
    for (const trk of stream.getTracks()) trk.stop()
    voiceRecStarting = false
    voiceRecPendingStop = null
    recordFor(null)
    syncIosAudioSession(Boolean(voice.channel || voice.call))
    return
  }
  const fmt = pickVoiceNoteFormat()
  let rec: MediaRecorder
  try {
    rec = fmt.mime ? new MediaRecorder(stream, { mimeType: fmt.mime }) : new MediaRecorder(stream)
  } catch (err) {
    for (const trk of stream.getTracks()) trk.stop()
    voiceRecStarting = false
    recordFor(null)
    syncIosAudioSession(Boolean(voice.channel || voice.call))
    reportError('voice_note_recorder', err instanceof Error ? err.message : String(err))
    showNoticeToast(tr('Impossible de démarrer l’enregistrement vocal', 'Unable to start voice recording'))
    return
  }
  voiceRecStarting = false
  voiceRec = rec
  voiceRecStream = stream
  voiceRecChunks = []
  voiceRecStartedAt = Date.now()
  voiceRecMime = rec.mimeType || fmt.mime || 'audio/webm'
  voiceRecExt = voiceRecMime.includes('ogg') ? 'ogg' : voiceRecMime.includes('mp4') ? 'm4a' : fmt.ext
  voiceRecDiscarded = false

  rec.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) voiceRecChunks.push(ev.data)
  }
  rec.onstop = () => {
    const chunks = voiceRecChunks.slice()
    const mime = voiceRecMime
    const ext = voiceRecExt
    const discard = voiceRecDiscarded
    cleanupVoiceRecorder()
    if (discard || !chunks.length) return
    const blob = new Blob(chunks, { type: mime || 'audio/webm' })
    if (blob.size < 64) return
    const file = new File([blob], voiceNoteFileName(new Date(), ext), { type: mime || 'audio/webm' })
    // A room is on its server: gone to another one meanwhile, its number would mean nothing there.
    if (where.channel && where.base !== net.base) { showNoticeToast(t.lineNotHere, 'warn'); return }
    stage(where, [file])
    sendStaged(where, '')
  }

  const bar = say.recording
  const dot = make('i', 'voicerec-dot')
  const timeEl = make('span', 'voicerec-time', '0:00')
  const maxEl = make('span', 'voicerec-max', '/ 2:00')
  const spacer = make('span', 'voicerec-spacer')
  bar.classList.toggle('hold-mode', holdMode)
  bar.classList.remove('slide-cancel')
  if (holdMode) {
    const hint = make('span', 'voicerec-hint', tr('← Glisser pour annuler', '← Slide to cancel'))
    voiceHoldHintEl = hint
    bar.replaceChildren(dot, timeEl, maxEl, spacer, hint)
  } else {
    voiceHoldHintEl = null
    const cancelBtn = textButton('b b-quiet b-sm', tr('Annuler', 'Cancel'), () => stopVoiceRecorder(false))
    const sendBtn = textButton('b b-main b-sm', tr('Envoyer', 'Send'), () => stopVoiceRecorder(true))
    bar.replaceChildren(dot, timeEl, maxEl, spacer, cancelBtn, sendBtn)
  }
  bar.hidden = false
  say.form.classList.add('recording')

  try {
    rec.start(250)
  } catch (err) {
    cleanupVoiceRecorder()
    reportError('voice_note_start', err instanceof Error ? err.message : String(err))
    showNoticeToast(tr('Impossible de démarrer l’enregistrement vocal', 'Unable to start voice recording'))
    return
  }

  voiceRecTimer = setInterval(() => {
    const elapsed = Math.floor((Date.now() - voiceRecStartedAt) / 1000)
    timeEl.textContent = formatVoiceDuration(elapsed)
    if (elapsed >= VOICE_NOTE_MAX_SECS) stopVoiceRecorder(true)
  }, 250)
}

/** Held, it records until let go (slid left, it is cancelled); pressed, until the next press. */
export function wireVoiceNote(say: Composer): void {
  const { mic: voiceNoteBtn } = say.bar
  voiceNoteBtn.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || voiceRec || voiceRecStarting) return
    voiceHoldPointerId = ev.pointerId
    voiceHoldStartX = ev.clientX
    voiceHoldActive = false
    voiceHoldCancelled = false
    try { voiceNoteBtn.setPointerCapture(ev.pointerId) } catch { /* ignore */ }
    if (voiceHoldTimer) clearTimeout(voiceHoldTimer)
    voiceHoldTimer = setTimeout(() => {
      voiceHoldTimer = null
      if (voiceHoldPointerId !== ev.pointerId) return
      voiceHoldActive = true
      navigator.vibrate?.(12)
      void startVoiceRecorder(say, true)
    }, HOLD_TO_RECORD_MS)
  })

  voiceNoteBtn.addEventListener('pointermove', (ev) => {
    if (ev.pointerId !== voiceHoldPointerId || !voiceHoldActive) return
    const dx = ev.clientX - voiceHoldStartX
    const cancel = shouldCancelVoiceSlide(dx)
    if (cancel && !voiceHoldCancelled) {
      navigator.vibrate?.(10)
    }
    voiceHoldCancelled = cancel
    say.recording.classList.toggle('slide-cancel', cancel)
    say.form.classList.toggle('voice-hold-cancel', cancel)
    if (voiceHoldHintEl) {
      voiceHoldHintEl.textContent = cancel
        ? tr('Relâcher pour annuler', 'Release to cancel')
        : tr('← Glisser pour annuler', '← Slide to cancel')
      const shift = Math.max(-64, Math.min(0, Math.round(dx * 0.5)))
      voiceHoldHintEl.style.transform = shift < 0 ? `translateX(${shift}px)` : ''
    }
  })

  const finishVoiceHold = (ev: PointerEvent): void => {
    if (ev.pointerId !== voiceHoldPointerId) return
    if (voiceHoldTimer) { clearTimeout(voiceHoldTimer); voiceHoldTimer = null }
    voiceHoldPointerId = null
    if (!voiceHoldActive) return
    const cancelled = ev.type === 'pointercancel' || voiceHoldCancelled
    voiceHoldActive = false
    voiceHoldCancelled = false
    voiceSkipNextClick = true
    setTimeout(() => { voiceSkipNextClick = false }, 120)
    stopVoiceRecorder(!cancelled)
  }

  voiceNoteBtn.addEventListener('pointerup', finishVoiceHold)
  voiceNoteBtn.addEventListener('pointercancel', finishVoiceHold)

  voiceNoteBtn.addEventListener('click', () => {
    if (voiceSkipNextClick) { voiceSkipNextClick = false; return }
    // Being recorded in another conversation: this button has no say in it.
    if (voiceRec) { if (!recordingElsewhere(say)) stopVoiceRecorder(true) }
    else void startVoiceRecorder(say)
  })
}
