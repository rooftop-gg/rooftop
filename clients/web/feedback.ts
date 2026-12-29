/**
 * Text-first product feedback dialog for Rooftop with opt-in voice dictation.
 * Opens straight into the text composer without muting or deafening the live room.
 * Clicking Dictate starts microphone capture (muting & deafening the live room only while dictating),
 * writes the words in the textarea while they are said (runtime/feedback/engine.js, the shared feedback module, kept as it comes),
 * and immediately restores room audio when dictation stops, submits, or closes.
 */
import { icon } from './icons'
import { glyphButton, iconTextButton, plainGlyphButton, textButton } from './buttons'
import { MOST as MAX_SHOTS, canShoot, fromFile, hears, listen, rand, shootTab } from './runtime/feedback/engine.js'
import { beginMark, burnMarks, drawMarks, extendMark, worthKeeping, type Mark, type MarkTool } from './shot-marks'
import { lang, locale, t, tr } from './words'

interface Shot { data: string; auto: boolean; marks: Mark[] }

export interface FeedbackHooks {
  dialogEl: HTMLDialogElement
  getContext: () => { view: string; version: string; size: string; platform: string }
  submit: (payload: { id: string; text: string; shot?: string; shots?: string[]; video?: string; spoken?: boolean; view: string; version: string; size: string; platform: string }) => Promise<boolean>
  transcribe?: (wav: ArrayBuffer, live: boolean) => Promise<Response>
  isInVoice?: () => boolean
  onVoiceCapture?: (active: boolean) => boolean | void
  getPreferredInputDevice?: () => string | undefined
  notify: (text: string, kind?: 'info' | 'warn') => void
}

const MAX_VIDEO_BYTES = 12 * 1024 * 1024
/** The engine's level (0 to 1) above which someone is talking, and how long the light stays on between two words. */
const SPEAKING_LEVEL = 0.11
const SPEAKING_HOLD_MS = 700

async function fileToDataUrl(file: Blob): Promise<string | null> {
  return await new Promise<string | null>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(file)
  })
}

export interface FeedbackOpenOptions {
  initialShot?: string
}

export interface FeedbackController {
  open(opts?: FeedbackOpenOptions): Promise<void>
  reset(): void
  close(): void
  readonly isOpen: boolean
}

export function createFeedbackUi(hooks: FeedbackHooks): FeedbackController {
  const { dialogEl } = hooks
  let shots: Shot[] = []
  let attachedVideo: { name: string; data: string; size: number } | null = null
  // Kept only in this window. Never retain screenshots or audio after closing.
  let draft = ''
  // The same from one try to the next: a feedback whose answer was lost is not filed twice.
  let id = rand(16)
  let sent = false
  let sending = false
  let spokenUsed = false
  let voiceSession: ReturnType<typeof listen> | null = null
  let voiceIsolated = false
  let closeTimer: number | null = null
  let sessionToken = 0
  // While the window is open, no other text field takes the keyboard (the chat composer took it after
  // a call, and half of the feedback went into the chat): the focus comes back to the feedback text.
  let holdFocus: ((ev: FocusEvent) => void) | null = null
  let stopWhenHidden: (() => void) | null = null
  const releaseFocus = (): void => {
    if (holdFocus) document.removeEventListener('focusin', holdFocus, true)
    holdFocus = null
  }

  const clearTimers = (): void => {
    if (closeTimer !== null) {
      window.clearTimeout(closeTimer)
      closeTimer = null
    }
  }

  const stopVoice = (): void => {
    const was = voiceSession
    voiceSession = null
    void was?.stop()
    if (voiceIsolated) {
      voiceIsolated = false
      hooks.onVoiceCapture?.(false)
    }
  }

  const close = (): void => {
    if (dialogEl.open && !sent) draft = dialogEl.querySelector('textarea')?.value ?? draft
    sessionToken += 1
    clearTimers()
    stopVoice()
    releaseFocus()
    if (stopWhenHidden) document.removeEventListener('visibilitychange', stopWhenHidden)
    stopWhenHidden = null
    dialogEl.classList.remove('fb-kept')
    if (dialogEl.open) dialogEl.close()
    dialogEl.replaceChildren()
    shots = []
    attachedVideo = null
    sending = false
    spokenUsed = false
  }

  async function open(opts?: FeedbackOpenOptions): Promise<void> {
    if (dialogEl.open) { close(); return }
    sent = false
    const mySession = ++sessionToken
    spokenUsed = false
    sending = false

    shots = []
    attachedVideo = null

    const card = document.createElement('div')
    card.className = 'fb-card'

    const head = document.createElement('div')
    head.className = 'fb-head'

    const headLeft = document.createElement('div')
    headLeft.className = 'fb-head-left'
    const tag = document.createElement('span')
    tag.className = 'fb-tag'
    tag.textContent = t.feedbackOpen
    const title = document.createElement('h3')
    title.textContent = t.feedbackTitle
    headLeft.append(tag, title)

    const headRight = document.createElement('div')
    headRight.className = 'fb-head-right'

    const micBtn = document.createElement('button')
    micBtn.type = 'button'
    micBtn.className = 'fb-mic-pill is-off'
    micBtn.setAttribute('aria-pressed', 'false')
    micBtn.innerHTML = `<span class="fb-mic-icon" aria-hidden="true">${icon('mic')}</span><span class="fb-mic-dot" aria-hidden="true"></span><span class="fb-mic-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span><span class="fb-mic-label"></span>`
    const micLabel = micBtn.querySelector<HTMLElement>('.fb-mic-label')!
    const micBars = [...micBtn.querySelectorAll<HTMLElement>('.fb-mic-bars i')]
    micLabel.textContent = t.feedbackMicOff

    const closeBtn = plainGlyphButton('b b-quiet b-icon b-sm', 'x', t.menuCancel, close)

    const hasMic = typeof navigator.mediaDevices?.getUserMedia === 'function' && hears(locale)
    headRight.append(closeBtn)
    head.append(headLeft, headRight)

    const lede = document.createElement('p')
    lede.className = 'fb-lede'
    lede.textContent = hooks.transcribe && hasMic ? t.feedbackLede : t.feedbackLedeTextOnly

    const callBanner = document.createElement('p')
    callBanner.className = 'fb-call-banner'
    callBanner.hidden = true
    callBanner.textContent = t.feedbackRoomPaused

    const voiceHint = document.createElement('p')
    voiceHint.className = 'fb-voice-hint'
    voiceHint.hidden = true
    voiceHint.textContent = t.feedbackVoiceHint

    const micOffBanner = document.createElement('div')
    micOffBanner.className = 'fb-mic-warn'
    micOffBanner.hidden = true
    const micOffText = document.createElement('span')
    micOffText.textContent = t.feedbackMicFallback
    const micResumeBtn = document.createElement('button')
    micResumeBtn.type = 'button'
    micResumeBtn.className = 'fb-mic-resume'
    micResumeBtn.textContent = t.feedbackMicResume
    micOffBanner.append(micOffText, micResumeBtn)

    const textarea = document.createElement('textarea')
    textarea.className = 'fb-text'
    textarea.value = draft
    textarea.rows = 3
    textarea.maxLength = 4000
    textarea.placeholder = t.feedbackPlaceholder

    const listeningStrip = document.createElement('p')
    listeningStrip.className = 'fb-live'
    listeningStrip.hidden = true
    listeningStrip.innerHTML = `<span class="fb-mic-dot" aria-hidden="true" style="display:inline-block;vertical-align:middle;margin-right:6px;background:#34d399;animation:fb-pulse 1.1s ease-in-out infinite"></span><span></span>`
    listeningStrip.querySelector('span:last-child')!.textContent = t.feedbackListeningStatus

    const note = document.createElement('p')
    note.className = 'fb-note'
    note.setAttribute('role', 'status')

    const shotsWrap = document.createElement('div')
    shotsWrap.className = 'fb-shots'
    const videoChip = document.createElement('div')
    videoChip.className = 'fb-video-chip'
    videoChip.hidden = true
    const syncVideo = (): void => {
      videoChip.replaceChildren()
      videoChip.hidden = !attachedVideo
      if (!attachedVideo) return
      const left = document.createElement('span')
      left.className = 'fb-video-left'
      left.innerHTML = `${icon('film')}<span></span>`
      const mb = (attachedVideo.size / (1024 * 1024)).toFixed(1)
      left.querySelector('span')!.textContent = `${attachedVideo.name} (${mb} ${lang === 'fr' ? 'Mo' : 'MB'})` // lang-ok: a unit
      const rm = glyphButton('b b-quiet b-icon b-sm', 'x', tr('Retirer la vidéo', 'Remove video'), () => {
        attachedVideo = null
        syncVideo()
        textarea.focus()
      })
      videoChip.append(left, rm)
    }
    const attachVideoFile = async (file: File): Promise<void> => {
      if (file.size > MAX_VIDEO_BYTES) {
        hooks.notify(tr('Vidéo trop lourde (12 Mo maximum).', 'Video too large (12 MB max).'), 'warn')
        return
      }
      const lower = file.name.toLowerCase()
      const okType = file.type === 'video/mp4' || file.type === 'video/webm' || file.type === 'video/quicktime'
        || lower.endsWith('.mp4') || lower.endsWith('.webm') || lower.endsWith('.mov') || lower.endsWith('.m4v')
      if (!okType) {
        hooks.notify(tr('Format vidéo non pris en charge (MP4, WebM ou MOV).', 'Unsupported video format (MP4, WebM, or MOV).'), 'warn')
        return
      }
      const raw = await fileToDataUrl(file)
      if (!raw) return
      attachedVideo = { name: file.name || 'clip.mp4', data: raw, size: file.size }
      syncVideo()
    }
    // The picture that goes with the feedback, big: circled or hidden on it, right here. Several: the thumbnails choose.
    const stage = document.createElement('div')
    stage.className = 'fb-stage'
    stage.hidden = true
    const stagePic = document.createElement('div')
    stagePic.className = 'fb-stage-pic'
    const zoomImg = document.createElement('img')
    zoomImg.alt = ''
    zoomImg.draggable = false
    const canvas = document.createElement('canvas')
    canvas.className = 'fb-canvas'
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', tr('Entourer', 'Circle'))
    stagePic.append(zoomImg, canvas)
    const drawTools = document.createElement('div')
    drawTools.className = 'fb-draw'
    const toolSeg = document.createElement('div')
    toolSeg.className = 'seg fb-seg'
    toolSeg.setAttribute('role', 'group')
    let tool: MarkTool = 'circle'
    const toolBtn = (id: MarkTool, glyph: string, label: string): HTMLButtonElement => {
      const button = iconTextButton('b b-tab b-sm', glyph, label, () => { tool = id; paintMarks() })
      button.dataset.mark = id
      toolSeg.append(button)
      return button
    }
    const circleBtn = toolBtn('circle', 'pencil', tr('Entourer', 'Circle'))
    const hideBtn = toolBtn('hide', 'eye-off', tr('Masquer', 'Hide'))
    const undoBtn = glyphButton('b b-quiet b-icon b-sm fb-undo', 'undo', tr('Annuler le dernier trait', 'Undo the last mark'), () => { zoomed?.marks.pop(); paintMarks() })
    const eraseBtn = glyphButton('b b-quiet b-icon b-sm fb-erase', 'trash-2', tr('Effacer tout ce qui est dessiné', 'Erase everything drawn'), () => { if (zoomed) zoomed.marks = []; paintMarks() })
    drawTools.append(toolSeg, undoBtn, eraseBtn)
    stage.append(stagePic, drawTools)
    let zoomed: Shot | null = null
    let drawing: Mark | null = null
    const paintMarks = (): void => {
      for (const [button, id] of [[circleBtn, 'circle'], [hideBtn, 'hide']] as const) {
        button.classList.toggle('on', tool === id)
        button.setAttribute('aria-pressed', String(tool === id))
      }
      const marks = [...(zoomed?.marks ?? []), ...(drawing ? [drawing] : [])]
      undoBtn.disabled = eraseBtn.disabled = !zoomed?.marks.length
      const ratio = window.devicePixelRatio || 1
      const width = Math.round(canvas.clientWidth * ratio), height = Math.round(canvas.clientHeight * ratio)
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height }
      const pen = canvas.getContext('2d')
      if (!pen) return
      pen.clearRect(0, 0, width, height)
      drawMarks(pen, width, height, marks)
    }
    zoomImg.addEventListener('load', paintMarks)
    const at = (ev: PointerEvent): { x: number; y: number } => {
      const box = canvas.getBoundingClientRect()
      return { x: (ev.clientX - box.left) / box.width, y: (ev.clientY - box.top) / box.height }
    }
    canvas.addEventListener('pointerdown', (ev) => {
      if (!zoomed || sending || drawing || ev.button !== 0) return
      ev.preventDefault()
      canvas.setPointerCapture(ev.pointerId)
      drawing = beginMark(tool, at(ev))
    })
    canvas.addEventListener('pointermove', (ev) => {
      if (!drawing || !canvas.hasPointerCapture(ev.pointerId)) return
      extendMark(drawing, at(ev))
      paintMarks()
    })
    const endMark = (): void => {
      if (drawing && zoomed && worthKeeping(drawing)) zoomed.marks.push(drawing)
      drawing = null
      paintMarks()
    }
    canvas.addEventListener('pointerup', endMark)
    canvas.addEventListener('pointercancel', () => { drawing = null; paintMarks() })

    const syncShots = (): void => {
      shotsWrap.replaceChildren()
      shotsWrap.hidden = shots.length === 0
      if (zoomed === null || !shots.includes(zoomed)) zoomed = shots.at(-1) ?? null
      drawing = null
      stage.hidden = zoomed === null
      if (zoomed === null) zoomImg.removeAttribute('src')
      else if (zoomImg.src !== zoomed.data) zoomImg.src = zoomed.data
      paintMarks()
      shots.forEach((item, idx) => {
        const fig = document.createElement('figure')
        fig.className = 'fb-shot'
        fig.classList.toggle('is-zoomed', zoomed === item)
        const open = document.createElement('button')
        open.type = 'button'
        open.className = 'fb-shot-open'
        open.title = t.feedbackZoomShot
        open.setAttribute('aria-label', t.feedbackZoomShot)
        open.setAttribute('aria-pressed', String(zoomed === item))
        const imgEl = document.createElement('img')
        imgEl.alt = ''
        imgEl.draggable = false
        imgEl.src = item.data
        open.append(imgEl)
        open.addEventListener('click', () => {
          zoomed = item
          syncShots()
          textarea.focus()
        })
        fig.append(open)
        if (item.auto) {
          const badge = document.createElement('span')
          badge.className = 'fb-shot-badge'
          badge.textContent = 'Auto'
          fig.append(badge)
        }
        const rm = glyphButton('b b-quiet b-icon b-sm fb-remove', 'x', t.feedbackRemoveShot, () => {
          shots.splice(idx, 1)
          syncShots()
          textarea.focus()
        })
        fig.append(rm)
        shotsWrap.append(fig)
      })
    }
    const appendShot = (data: string, auto = false): void => {
      if (shots.length >= MAX_SHOTS) {
        hooks.notify(tr(`Maximum ${MAX_SHOTS} captures par avis.`, `Up to ${MAX_SHOTS} screenshots per feedback.`), 'warn')
        return
      }
      zoomed = { data, auto, marks: [] }
      shots.push(zoomed)
      syncShots()
    }
    const attachImage = async (file: File): Promise<void> => {
      const picture = await fromFile(file).catch(() => null)
      if (picture && mySession === sessionToken) appendShot(picture)
    }
    syncShots()

    let capturingScreen = false

    const paintLevel = (level: number): void => {
      const scales = [0.55, 1.0, 0.85, 0.65]
      for (let i = 0; i < micBars.length; i += 1) {
        const bar = micBars[i]
        if (!bar) continue
        const h = Math.max(0.18, Math.min(1, level * scales[i]!))
        bar.style.transform = `scaleY(${h.toFixed(2)})`
      }
    }

    const setMicVisual = (mode: 'listening' | 'speaking' | 'off' | 'denied'): void => {
      const active = mode === 'listening' || mode === 'speaking'
      micBtn.classList.toggle('is-on', active)
      micBtn.classList.toggle('is-speaking', mode === 'speaking')
      micBtn.classList.toggle('is-denied', mode === 'denied')
      micBtn.classList.toggle('is-off', mode === 'off')
      micBtn.setAttribute('aria-pressed', active ? 'true' : 'false')
      micLabel.textContent =
        mode === 'speaking'
          ? t.feedbackMicSpeaking
          : mode === 'listening'
            ? t.feedbackMicOn
            : mode === 'denied'
              ? t.feedbackMicDenied
              : t.feedbackMicOff
      micOffBanner.hidden = mode !== 'denied'
      micOffText.textContent = t.feedbackMicFallback
      micResumeBtn.hidden = false
      voiceHint.hidden = mode !== 'off' || !hasMic || !hooks.transcribe || !hooks.isInVoice?.()
      listeningStrip.hidden = !active
      textarea.placeholder = active ? t.feedbackListeningPlaceholder : t.feedbackPlaceholder
      if (!active) {
        callBanner.hidden = true
        paintLevel(0)
      }
    }

    // What is written, then the sentences still being said, by the order they were begun.
    let written = draft
    const live = new Map<string, string>()
    // Sentences the person corrected by hand while they were being said: they stay as written.
    const corrected = new Set<string>()
    let dictations = 0
    // The last sentence is still on its way when the microphone closes: Send waits for it.
    let settled: Promise<unknown> = Promise.resolve()
    const joinText = (a: string, b: string): string => (a && b ? `${a.trimEnd()} ${b.trim()}` : a || b.trim())
    const paintText = (): void => {
      textarea.value = [...live.values()].reduce(joinText, written)
      textarea.scrollTop = textarea.scrollHeight
    }

    const startVoiceCapture = (): void => {
      if (!hooks.transcribe || !hasMic || voiceSession || sending) return
      const dictation = ++dictations
      const mine = (): boolean => mySession === sessionToken && dialogEl.open
      const here = (): boolean => mine() && voiceSession === session
      // The room is isolated before the microphone answers: it never hears the dictation.
      voiceIsolated = true
      callBanner.hidden = !hooks.onVoiceCapture?.(true)
      let heardUntil = 0
      const session = voiceSession = listen(hooks.transcribe, {
        on: () => { if (here()) setMicVisual('listening') },
        level: (v) => {
          if (!here()) return
          paintLevel(v)
          const now = performance.now()
          if (v > SPEAKING_LEVEL) {
            if (now > heardUntil) setMicVisual('speaking')
            heardUntil = now + SPEAKING_HOLD_MS
          } else if (heardUntil && now > heardUntil) {
            heardUntil = 0
            setMicVisual('listening')
          }
        },
        partial: (text, n) => {
          const key = `${dictation}.${n}`
          if (!mine() || corrected.has(key)) return
          spokenUsed = true
          live.set(key, text)
          paintText()
        },
        final: (text, n) => {
          const key = `${dictation}.${n}`
          if (!mine() || corrected.has(key)) return
          // No answer for the whole sentence: the words already shown are kept.
          const said = text ?? live.get(key) ?? ''
          live.delete(key)
          if (said) { spokenUsed = true; written = joinText(written, said) }
          paintText()
        },
        off: (why) => {
          if (!here()) return
          stopVoice()
          setMicVisual(why === 'denied' ? 'denied' : 'off')
        },
        mic: () => {},
      }, hooks.getPreferredInputDevice?.()?.trim())
    }
    const endVoice = (): void => {
      settled = voiceSession?.stop() ?? settled
      stopVoice()
      setMicVisual('off')
    }

    micBtn.addEventListener('click', () => {
      if (voiceSession) { endVoice(); textarea.focus() } else startVoiceCapture()
    })
    micResumeBtn.addEventListener('click', startVoiceCapture)
    // The microphone never stays open behind another app or tab.
    stopWhenHidden = () => { if (document.hidden && voiceSession) endVoice() }
    document.addEventListener('visibilitychange', stopWhenHidden)

    // Paste one or more images directly into textarea
    textarea.addEventListener('paste', async (ev) => {
      // Every file is taken before the first await: the clipboard is emptied once the event is over.
      const files = [...(ev.clipboardData?.items ?? [])]
        .filter((item) => item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((file): file is File => !!file)
      if (!files.length) return
      ev.preventDefault()
      for (const file of files) {
        if (shots.length >= MAX_SHOTS) break
        await attachImage(file)
      }
    })
    textarea.addEventListener('input', () => {
      written = textarea.value
      for (const key of live.keys()) corrected.add(key)
      live.clear()
    })

    const fileInput = document.createElement('input')
    fileInput.type = 'file'
    fileInput.accept = 'image/*'
    fileInput.multiple = true
    fileInput.hidden = true
    fileInput.addEventListener('change', async () => {
      const files = [...(fileInput.files ?? [])]
      fileInput.value = ''
      for (const file of files) {
        if (shots.length >= MAX_SHOTS) break
        await attachImage(file)
      }
    })

    const videoInput = document.createElement('input')
    videoInput.type = 'file'
    videoInput.accept = 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v'
    videoInput.hidden = true
    videoInput.addEventListener('change', async () => {
      const file = videoInput.files?.[0]
      videoInput.value = ''
      if (file) await attachVideoFile(file)
    })

    // Support drag-and-drop of additional images or a short video onto the feedback card
    card.addEventListener('dragover', (ev) => {
      if (ev.dataTransfer?.types.includes('Files')) ev.preventDefault()
    })
    card.addEventListener('drop', async (ev) => {
      const all = [...(ev.dataTransfer?.files ?? [])]
      const imgs = all.filter((f) => f.type.startsWith('image/'))
      const vid = all.find((f) => f.type.startsWith('video/'))
      if (!imgs.length && !vid) return
      ev.preventDefault()
      for (const file of imgs) {
        if (shots.length >= MAX_SHOTS) break
        await attachImage(file)
      }
      if (vid) await attachVideoFile(vid)
    })

    const tools = document.createElement('div')
    tools.className = 'fb-tools'

    const imgBtn = iconTextButton('b b-quiet b-sm', 'image-plus', t.feedbackAddImg, () => { fileInput.click() })

    const vidBtn = iconTextButton('b b-quiet b-sm', 'film', tr('Vidéo', 'Video'), () => { videoInput.click() })
    vidBtn.title = tr('Joindre une courte vidéo (12 Mo max)', 'Attach a short video (12 MB max)')

    const capBtn = document.createElement('button')
    capBtn.type = 'button'
    capBtn.className = 'b b-quiet b-sm'
    capBtn.hidden = !canShoot
    capBtn.innerHTML = `${icon('monitor')}<span></span>`
    capBtn.querySelector('span')!.textContent = t.feedbackCapture
    capBtn.addEventListener('click', async () => {
      if (capturingScreen || sending) return
      capturingScreen = true
      // Hidden, not closed: the window comes back with everything it holds. What is not this page is thrown away unseen.
      const grabbed = await shootTab((off) => { dialogEl.style.visibility = off ? 'hidden' : '' }).catch(() => null)
      capturingScreen = false
      if (mySession !== sessionToken) return
      if (grabbed) appendShot(grabbed)
      textarea.focus()
    })

    const sendBtn = document.createElement('button')
    sendBtn.type = 'button'
    sendBtn.className = 'b b-main b-sm fb-send'
    sendBtn.textContent = t.feedbackSend

    const doSubmit = async (): Promise<void> => {
      if (sending) return
      sending = true
      endVoice()
      textarea.readOnly = true
      await settled
      textarea.readOnly = false
      sending = false
      if (mySession !== sessionToken) return
      const text = textarea.value.trim()
      if (!text && shots.length === 0 && !attachedVideo) {
        note.className = 'fb-note'
        note.textContent = t.feedbackEmpty
        textarea.focus()
        return
      }
      sending = true
      sendBtn.disabled = true
      sendBtn.textContent = t.feedbackSending
      note.className = 'fb-note'
      note.textContent = t.feedbackSending
      const ctx = hooks.getContext()
      try {
        // What was hidden leaves this device as a black box, or the feedback does not leave.
        const shotUrls = await Promise.all(shots.map((one) => burnMarks(one.data, one.marks)))
        if (mySession !== sessionToken) return
        const ok = await hooks.submit({
          id,
          text,
          ...(shotUrls.length ? { shot: shotUrls[0], shots: shotUrls } : {}),
          ...(attachedVideo ? { video: attachedVideo.data } : {}),
          ...(spokenUsed ? { spoken: true } : {}),
          ...ctx,
        })
        if (ok) id = rand(16)
        if (mySession !== sessionToken) {
          if (ok && sessionToken === mySession + 1 && draft.trim() === text) draft = ''
          return
        }
        if (ok) {
          sent = true
          draft = ''
          dialogEl.classList.add('fb-kept')
          note.className = 'fb-note fb-sent-msg'
          note.textContent = t.feedbackSent
          closeTimer = window.setTimeout(() => close(), 1450)
        } else {
          hooks.notify(t.feedbackFail, 'warn')
          note.className = 'fb-note bad'
          note.textContent = t.feedbackFail
          sending = false
          sendBtn.disabled = false
          sendBtn.textContent = t.feedbackSend
        }
      } catch {
        if (mySession !== sessionToken) return
        hooks.notify(t.feedbackFail, 'warn')
        note.className = 'fb-note bad'
        note.textContent = t.feedbackFail
        sending = false
        sendBtn.disabled = false
        sendBtn.textContent = t.feedbackSend
      }
    }

    sendBtn.addEventListener('click', () => { void doSubmit() })
    card.addEventListener('keydown', (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') { ev.preventDefault(); void doSubmit() }
      else if (ev.key === 'Escape') { ev.preventDefault(); close() }
    })

    tools.append(capBtn, imgBtn, vidBtn)
    if (hooks.transcribe && hasMic) tools.append(micBtn)
    const foot = document.createElement('div')
    foot.className = 'small-foot'
    foot.append(textButton('b b-soft b-sm', t.cancel, close), sendBtn)

    const hint = document.createElement('small')
    hint.className = 'fb-hint'
    hint.textContent = t.feedbackAutoHint

    card.append(head, lede, callBanner, voiceHint, micOffBanner, textarea, listeningStrip, note, shotsWrap, stage, videoChip, tools, foot, hint, fileInput, videoInput)
    dialogEl.replaceChildren(card)
    if (opts?.initialShot && opts.initialShot.startsWith('data:image/')) {
      appendShot(opts.initialShot, true)
    }
    dialogEl.classList.remove('fb-kept')
    setMicVisual('off')
    dialogEl.show()
    releaseFocus()
    holdFocus = (ev: FocusEvent): void => {
      const el = ev.target
      if (mySession !== sessionToken || !dialogEl.open || capturingScreen) return
      if (!(el instanceof HTMLElement) || dialogEl.contains(el)) return
      const typing = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'range', 'file', 'submit', 'reset', 'color'].includes(el.type)) || el.isContentEditable
      if (!typing) return
      el.blur()
      textarea.focus({ preventScroll: true })
    }
    document.addEventListener('focusin', holdFocus, true)
    // Text-first default: keyboard lands immediately in the composer without touching the live room.
    textarea.focus()
  }

  return {
    open,
    close,
    reset() { close(); draft = ''; id = rand(16) },
    get isOpen() { return dialogEl.open },
  }
}
