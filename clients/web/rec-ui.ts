import { UPLOAD_MAX, formatFileSize } from '../../shared/protocol'
import { buildRecordingFilename, formatClock, formatSavedText, hasSavedText, isVideoClip, type RooftopRecorder, type SavedMedia, type SavedMediaMeta } from './runtime/recorder'
import { CLIP_MAX_BYTES, cleanClipFilename, parseClipFilm } from './runtime/clip-film'
import { createClipCut, type ClipCutter } from './clip-cut'
import { el } from './element'
import { icon } from './icons'
import { glyphButton, iconTextButton, plainGlyphButton } from './buttons'
import { lang, locale, t, tr } from './words'

/**
 * What one records in a call: the line that says it is recording, « Faire un clip » (a video clip, its start and its end),
 * and the library of clips and recordings kept on this device. All in `#recmodal`; a video plays in the viewer.
 */

export interface ClipChatTargetInfo {
  label: string
  encrypted: boolean
  isDm: boolean
}

export interface RecUiHooks {
  recorder: RooftopRecorder
  modalEl: HTMLElement
  hudEl: HTMLElement
  canSendToChat: () => boolean
  getChatTarget?: () => ClipChatTargetInfo | null
  sendToChat: (media: SavedMedia, title: string) => Promise<boolean>
  /** Plays a video in the viewer, over the library. */
  view: (media: SavedMedia, url: string) => void
  saveFile: (name: string, bytes: ArrayBuffer, mime: string) => Promise<boolean>
  notify: (text: string) => void
  onTelemetry?: (event: string, detail: string) => void
  onPlaySound?: (kind: 'tick') => void
}

export interface RecUiController {
  readonly open: boolean
  paintHud(): void
  /** What was just kept: a video clip opens in « Faire un clip », a sound or a recording in the library. */
  showSaved(media: SavedMedia): void
  openLibrary(shown?: string): Promise<void>
  close(): void
}

export function createRecUi(hooks: RecUiHooks): RecUiController {
  const { recorder, modalEl, hudEl } = hooks
  const urls = new Map<string, string>()
  let thumbs: IntersectionObserver | null = null
  let isOpen = false

  const urlOf = (media: SavedMedia): string => {
    let url = urls.get(media.id)
    if (!url) urls.set(media.id, url = URL.createObjectURL(media.blob))
    return url
  }
  const letGo = (): void => {
    thumbs?.disconnect()
    thumbs = null
    for (const url of urls.values()) URL.revokeObjectURL(url)
    urls.clear()
  }

  function close(): void {
    if (!isOpen && modalEl.hidden) return
    isOpen = false
    letGo()
    modalEl.hidden = true
    modalEl.replaceChildren()
  }

  modalEl.addEventListener('click', (ev) => {
    if (ev.target === modalEl) close()
  })

  function paintHud(): void {
    const st = recorder.state
    const hasPeers = st.peerRecorders.length > 0
    if (!st.recording && !hasPeers) {
      hudEl.hidden = true
      hudEl.dataset.sig = ''
      return
    }
    hudEl.hidden = false
    const peerNames = st.peerRecorders.map((p) => p.name).join(', ')
    const clock = formatClock(st.elapsedMs)
    const size = st.estimatedBytes > 0 ? formatFileSize(st.estimatedBytes, lang) : ''
    const sig = `${st.recording}|${st.paused}|${peerNames}|${lang}`
    if (hudEl.dataset.sig === sig && st.recording) {
      const clockEl = hudEl.querySelector<HTMLElement>('.rechud-time')
      if (clockEl && clockEl.textContent !== clock) clockEl.textContent = clock
      const sizeEl = hudEl.querySelector<HTMLElement>('.rechud-size')
      if (sizeEl && sizeEl.textContent !== size) sizeEl.textContent = size
      return
    }
    hudEl.dataset.sig = sig
    const parts: HTMLElement[] = []

    if (st.recording) {
      const pill = el('div', `rechud-pill mine${st.paused ? ' paused' : ''}`)
      const dot = el('i', 'rechud-dot')
      const badge = el('span', 'rechud-lbl', st.paused ? t.recPaused : t.recLive)
      const time = el('span', 'rechud-time', clock)
      const sizeEl = el('span', 'rechud-size', size)

      const pauseBtn = glyphButton('b b-quiet b-icon b-sm rechud-btn', st.paused ? 'play' : 'pause', st.paused ? t.recResume : t.recPause, () => {
        if (recorder.state.paused) recorder.resumeRecording()
        else recorder.pauseRecording()
      })

      const stopBtn = iconTextButton('b b-danger b-sm rechud-stop', 'square', 'Stop', () => {
        void recorder.stopRecording().then((saved) => {
          if (saved) showSaved(saved)
        })
      })
      stopBtn.title = t.recStop

      pill.append(dot, badge, time, sizeEl, pauseBtn, stopBtn)
      parts.push(pill)
    }

    if (hasPeers) {
      const peerPill = el('div', 'rechud-pill peer')
      peerPill.append(el('i', 'rechud-dot'), el('span', '', t.recPeerNotice(peerNames)))
      parts.push(peerPill)
    }

    hudEl.replaceChildren(...parts)
  }

  function showSaved(media: SavedMedia): void {
    if (isVideoClip(media)) openClip(media)
    else void openLibrary(media.id)
  }

  function openClip(media: SavedMedia): void {
    letGo()
    isOpen = true
    const name = tr('Faire un clip', 'Make a clip')
    let currentTitle = media.title

    const card = el('div', 'rec-card')
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-modal', 'true')
    card.setAttribute('aria-label', name)

    const head = el('div', 'rec-head')
    head.append(el('h3', '', name), plainGlyphButton('b b-quiet b-icon b-sm', 'x', t.menuCancel, close))

    const stage = el('div', 'rec-player')
    const player = Object.assign(document.createElement('video'), { controls: true, playsInline: true, preload: 'metadata', src: urlOf(media) })
    stage.append(player)

    const metaBox = el('div', 'rec-meta')
    const titleWrap = el('label', 'rec-title-wrap')
    titleWrap.append(el('span', '', t.clipTitleLabel))
    const titleIn = el('input', 'rec-title-in')
    titleIn.type = 'text'
    titleIn.value = currentTitle
    titleIn.maxLength = 80
    titleIn.addEventListener('change', () => {
      const next = titleIn.value.trim()
      if (!next) return
      currentTitle = next
      void recorder.renameMedia(media.id, next)
    })
    titleWrap.append(titleIn)

    metaBox.append(titleWrap)

    const acts = el('div', 'rec-acts')
    let activeCutter: ClipCutter | null = null
    const chatTarget = hooks.getChatTarget?.() ?? null
    const canSend = chatTarget ? true : hooks.canSendToChat()
    let fitsChat = media.size <= CLIP_MAX_BYTES

    const sendLabel = chatTarget
      ? tr('Envoyer dans {0}', 'Send to {0}').replace('{0}', chatTarget.label)
      : t.clipSendChat
    const sendIcon = chatTarget?.encrypted ? 'lock' : 'send'
    let sendBtn: HTMLButtonElement | null = null
    if (canSend) {
      sendBtn = el('button', 'b b-main rec-send')
      sendBtn.type = 'button'
      sendBtn.disabled = !fitsChat
      sendBtn.title = fitsChat ? sendLabel : t.clipTooLarge
      sendBtn.innerHTML = `${icon(sendIcon)}<span></span>`
      sendBtn.querySelector('span')!.textContent = fitsChat ? sendLabel : tr('Trop lourd (> 24 Mo)', 'Over 24 MB limit')
      sendBtn.addEventListener('click', async () => {
        if (!sendBtn) return
        const payloadMedia: SavedMedia = activeCutter
          ? (() => {
              const cutBlob = activeCutter.blob()
              return {
                ...media,
                blob: cutBlob,
                size: cutBlob.size,
                durationMs: activeCutter.span(),
                ext: activeCutter.ext,
                mimeType: activeCutter.mime,
              }
            })()
          : media
        if (payloadMedia.size > CLIP_MAX_BYTES) {
          hooks.notify(tr('Le clip dépasse 24 Mo. Raccourcis la durée ou enregistre-le sur ton PC.', 'The clip is over 24 MB. Shorten it or save it on your computer.'))
          return
        }
        sendBtn.disabled = true
        sendBtn.querySelector('span')!.textContent = t.clipSending
        const ok = await hooks.sendToChat(payloadMedia, currentTitle)
        if (ok) {
          hooks.onTelemetry?.('feat_video_clip', chatTarget?.isDm ? 'clip_send_dm' : 'clip_send_room')
          sendBtn.innerHTML = `${icon('check')}<span></span>`
          sendBtn.querySelector('span')!.textContent = t.clipSent
          setTimeout(close, 900)
        } else {
          sendBtn.disabled = false
          sendBtn.innerHTML = `${icon(sendIcon)}<span></span>`
          sendBtn.querySelector('span')!.textContent = sendLabel
        }
      })
      acts.append(sendBtn)
    }

    const downBtn = iconTextButton(`b ${canSend && fitsChat ? 'b-soft' : 'b-main'} rec-down`, 'download', tr('Enregistrer sur ce PC', 'Save on this PC'), async () => {
      const bytes = activeCutter ? activeCutter.file().buffer : await media.blob.arrayBuffer()
      const ext = activeCutter ? activeCutter.ext : media.ext
      const mime = activeCutter ? activeCutter.mime : media.mimeType
      const ok = await hooks.saveFile(cleanClipFilename(currentTitle, ext), bytes, mime)
      if (ok) {
        hooks.onTelemetry?.('feat_video_clip', 'clip_save')
        downBtn.innerHTML = `${icon('check')}<span></span>`
        downBtn.querySelector('span')!.textContent = t.saved
        setTimeout(() => {
          if (!downBtn.isConnected) return
          downBtn.innerHTML = `${icon('download')}<span></span>`
          downBtn.querySelector('span')!.textContent = tr('Enregistrer sur ce PC', 'Save on this PC')
        }, 1600)
      }
    })
    acts.append(downBtn)

    const warnLine = el('p', 'rec-warn', t.clipTooLarge)
    warnLine.hidden = !(canSend && !fitsChat)
    metaBox.append(warnLine)

    // The start and the end: read in the film itself, once its bytes are there.
    const cutSlot = el('div', 'rec-cut-slot')
    void media.blob.arrayBuffer().then((ab) => {
      if (!card.isConnected) return
      const film = parseClipFilm(new Uint8Array(ab), media.mimeType)
      if (!film) return
      activeCutter = createClipCut({
        film,
        video: player,
        maxClipMs: recorder.state.memoryTier.longestMs,
        chatEncrypted: Boolean(chatTarget?.encrypted),
        cut: media.cut ?? null,
        keepCut: (cut) => void recorder.keepCut(media.id, cut),
        onBoundsChange: ({ overCap }) => {
          fitsChat = !overCap
          if (sendBtn) {
            sendBtn.disabled = overCap
            sendBtn.title = overCap ? t.clipTooLarge : sendLabel
            const span = sendBtn.querySelector('span')
            if (span) span.textContent = overCap ? tr('Trop lourd (> 24 Mo)', 'Over 24 MB limit') : sendLabel
          }
          warnLine.hidden = !(canSend && overCap)
        },
      })
      cutSlot.replaceChildren(activeCutter.el)
    }).catch(() => undefined)

    card.append(head, stage, cutSlot, metaBox, acts)
    modalEl.replaceChildren(card)
    modalEl.hidden = false
  }

  /** The part one chose last time, when there is one: what leaves the library is what « Faire un clip » showed. */
  async function chosenPart(media: SavedMedia): Promise<SavedMedia> {
    const film = media.cut && isVideoClip(media) ? parseClipFilm(new Uint8Array(await media.blob.arrayBuffer()), media.mimeType) : null
    if (!film || !media.cut) return media
    const { from, to } = media.cut
    const blob = new Blob([film.cut(from, to)], { type: film.mime })
    return { ...media, blob, size: blob.size, durationMs: to - from, ext: film.ext, mimeType: film.mime }
  }

  const aboutOf = (item: SavedMediaMeta): string => {
    const what = item.kind === 'recording' ? tr('Appel enregistré', 'Recorded call') : item.hasVideo ? tr('Vidéo', 'Video') : tr('Son', 'Sound')
    return `${what} · ${formatClock(item.cut ? item.cut.to - item.cut.from : item.durationMs)} · ${formatFileSize(item.size, lang)}`
  }

  function libraryRow(item: SavedMediaMeta, when: string): { row: HTMLElement; play: () => Promise<void> } {
    const row = el('div', 'rec-lib-row')
    row.dataset.id = item.id
    const video = item.hasVideo
    const load = (): Promise<SavedMedia | null> => recorder.loadMedia(item.id)
    const isFilm = isVideoClip(item)

    /** A sound plays under its row, a video in the viewer. */
    const play = async (start = true): Promise<void> => {
      const already = row.querySelector('audio')
      if (already) { already.remove(); return }
      const media = await load()
      if (!media || !row.isConnected) return
      if (video) { hooks.view(media, urlOf(media)); return }
      const player = Object.assign(document.createElement('audio'), { controls: true, preload: 'metadata', src: urlOf(media) })
      player.className = 'rec-lib-audio'
      row.append(player)
      if (start) void player.play().catch(() => undefined)
    }

    const art = el('button', 'rec-lib-art')
    art.type = 'button'
    art.title = isFilm ? tr('Choisir le début et la fin', 'Choose the start and the end') : tr('Lire', 'Play')
    art.setAttribute('aria-label', art.title)
    art.innerHTML = icon(video ? 'film' : 'audio-lines')
    art.addEventListener('click', () => { void (isFilm ? load().then((media) => { if (media) openClip(media) }) : play()) })
    if (video) thumbs?.observe(art)

    const info = el('div', 'rec-lib-info')
    const name = el('input', 'rec-lib-name')
    name.type = 'text'
    name.value = item.title
    name.maxLength = 80
    name.setAttribute('aria-label', t.clipTitleLabel)
    name.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') name.blur() })
    name.addEventListener('change', () => {
      const next = name.value.trim()
      if (!next) { name.value = item.title; return }
      item.title = next
      void recorder.renameMedia(item.id, next)
    })
    const about = el('small', '', aboutOf(item))
    about.title = when
    info.append(name, about)

    const acts = el('div', 'rec-lib-acts')
    const done = (button: HTMLButtonElement, was: string): void => {
      button.innerHTML = icon('check')
      setTimeout(() => { if (button.isConnected) button.innerHTML = icon(was) }, 1500)
    }
    acts.append(glyphButton('b b-soft b-icon b-sm rec-lib-play', 'play', tr('Lire', 'Play'), () => { void play() }))
    if (hooks.canSendToChat() && (item.size <= UPLOAD_MAX || item.cut)) {
      const send = glyphButton('b b-soft b-icon b-sm rec-lib-send', 'send', t.clipSendChat, async () => {
        const media = await load()
        if (!media) return
        send.disabled = true
        const ok = await hooks.sendToChat(await chosenPart(media), item.title)
        if (ok) { send.innerHTML = icon('check'); setTimeout(close, 700) }
        else send.disabled = false
      })
      acts.append(send)
    }
    const down = glyphButton('b b-soft b-icon b-sm', 'download', t.clipDownload, async () => {
      const media = await load()
      if (!media) return
      const part = await chosenPart(media)
      if (await hooks.saveFile(buildRecordingFilename(item.title, part.ext), await part.blob.arrayBuffer(), part.mimeType)) done(down, 'download')
    })
    acts.append(down)
    // The summary and the transcript made before the Studio left: still here, in a file.
    if (hasSavedText(item)) {
      const text = glyphButton('b b-soft b-icon b-sm rec-lib-text', 'file-text', tr('Enregistrer le texte (résumé, transcription)', 'Save the text (summary, transcript)'), async () => {
        const said = formatSavedText(item, { recap: t.recRecapTitle, marks: t.recMarks, transcript: t.recTranscriptTitle })
        if (await hooks.saveFile(buildRecordingFilename(item.title, 'md'), new TextEncoder().encode(said).buffer, 'text/markdown;charset=utf-8')) done(text, 'file-text')
      })
      acts.append(text)
    }
    const del = glyphButton('b b-soft b-icon b-sm rec-lib-del', 'trash-2', t.clipDelete, async () => {
      if (!del.classList.contains('sure')) {
        del.classList.add('sure', 'b-danger')
        del.classList.remove('b-soft')
        del.title = t.sure
        del.setAttribute('aria-label', t.sure)
        return
      }
      await recorder.deleteMedia(item.id)
      void openLibrary()
    })
    acts.append(del)

    row.append(art, info, acts)
    return { row, play: () => play(false) }
  }

  /** `shown`: what was just kept. A sound has its player ready. */
  async function openLibrary(shown?: string): Promise<void> {
    letGo()
    isOpen = true
    const items = await recorder.listLibrary()
    if (!isOpen) return
    const card = el('div', 'rec-card rec-lib')
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-modal', 'true')
    card.setAttribute('aria-label', t.clipLibrary)
    const head = el('div', 'rec-head')
    head.append(el('h3', '', t.clipLibrary), plainGlyphButton('b b-quiet b-icon b-sm', 'x', t.menuCancel, close))
    card.append(head)

    if (!items.length) {
      const empty = el('div', 'rec-empty')
      empty.innerHTML = `${icon('film')}<p></p>`
      empty.querySelector('p')!.textContent = t.clipLibraryEmpty
      card.append(empty)
      modalEl.replaceChildren(card)
      modalEl.hidden = false
      return
    }
    // A video's picture is read when its row comes on screen, not for a whole library at once.
    thumbs = new IntersectionObserver((seen, watcher) => {
      for (const { target, isIntersecting } of seen) {
        if (!isIntersecting) continue
        watcher.unobserve(target)
        void recorder.loadMedia(target.closest<HTMLElement>('.rec-lib-row')?.dataset.id ?? '').then((media) => {
          if (media && target.isConnected) target.replaceChildren(Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'metadata', src: `${urlOf(media)}#t=0.1` }))
        })
      }
    })
    const list = el('div', 'rec-lib-list')
    const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    const rows = items.map((item) => ({ item, ...libraryRow(item, date.format(new Date(item.createdAt))) }))
    list.append(...rows.map((one) => one.row))
    const all = items.reduce((sum, one) => sum + one.size, 0)
    card.append(list, el('p', 'rec-lib-where', `${tr('Gardés sur cet appareil seulement', 'Kept on this device only')} · ${formatFileSize(all, lang)}`))
    modalEl.replaceChildren(card)
    modalEl.hidden = false
    const fresh = rows.find((one) => one.item.id === shown)
    if (fresh && !fresh.item.hasVideo) void fresh.play()
  }

  return {
    get open() { return isOpen },
    paintHud,
    showSaved,
    openLibrary,
    close,
  }
}
