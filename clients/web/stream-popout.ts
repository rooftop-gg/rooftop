/**
 * Multi-screen detached stream pop-out windows (real browser popup draggable onto another monitor)
 * plus native Picture-in-Picture controller. Shares the parent tab's existing MediaStream video track
 * with zero extra WebRTC/SFU bandwidth and keeps the video active even while the main tab is backgrounded.
 */
import { icon } from './icons'
import { currentFullscreenElement, exitDocumentFullscreen } from './runtime/fullscreen'
import { t } from './words'

export interface StreamPopoutDeps {
  getStream(id: string): MediaStream | null
  getName(id: string): string
  getSourceLabel(id: string): string
  isMine(id: string): boolean
  hasAudio(id: string): boolean
  isAudioMuted(id: string): boolean
  toggleAudioMute(id: string): void
  getQualityLabel(id: string): string
  isLive(id: string): boolean
  onChanged(): void
  onBlocked(): void
}

interface PopoutEntry {
  id: string
  win: Window
  video: HTMLVideoElement
  trackId: string
  nameEl: HTMLElement
  srcEl: HTMLElement
  qualEl: HTMLElement
  muteBtn: HTMLButtonElement
  fsBtn: HTMLButtonElement
  fullscreen: boolean
  idleTimer: number
  closed: boolean
}

const POPOUT_CSS = `
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:100%;height:100%;overflow:hidden;background:#08080b;color:#f4f4f7;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;user-select:none}
.stage{position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#060609}
video{width:100%;height:100%;object-fit:contain;display:block;background:#060609}
.bar{position:absolute;left:0;right:0;top:0;z-index:5;display:flex;align-items:center;gap:8px;padding:10px 12px 24px;
  background:linear-gradient(rgba(6,6,9,.86),rgba(6,6,9,.45) 60%,transparent);
  opacity:1;transition:opacity .18s ease}
.stage.idle .bar{opacity:0;pointer-events:none}
.stage.idle{cursor:none}
.who{display:inline-flex;align-items:center;gap:7px;min-width:0;font-size:13px;font-weight:600;color:#fff}
.who .name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:240px}
.live{display:inline-flex;align-items:center;gap:5px;padding:0 7px;height:18px;border-radius:999px;background:#e12d39;color:#fff;font-size:10px;font-weight:800;letter-spacing:.05em;flex:none}
.live::before{content:'';width:5px;height:5px;border-radius:50%;background:#fff}
.pill{padding:2px 8px;border-radius:999px;background:rgba(255,255,255,.12);color:rgba(255,255,255,.88);font-size:11.5px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;max-width:180px;overflow:hidden;text-overflow:ellipsis}
.pill[hidden]{display:none}
.spacer{flex:1}
.acts{display:inline-flex;align-items:center;gap:5px}
.btn{height:28px;min-width:28px;padding:0 8px;border:0;border-radius:8px;background:rgba(0,0,0,.52);box-shadow:inset 0 0 0 1px rgba(255,255,255,.15);color:#fff;font-size:12px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:5px;transition:background .12s,color .12s}
.btn:hover{background:rgba(255,255,255,.2)}
.btn.cut{background:#e12d39;box-shadow:none}
.btn[hidden]{display:none}
.btn .ico{width:14px;height:14px;display:block;flex:none}
.empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;color:rgba(255,255,255,.72);font-size:13px;font-weight:600}
.empty[hidden]{display:none}
`

function popoutFrameKey(id: string): string {
  return `rooftop-popout-${encodeURIComponent(id).replace(/[^a-zA-Z0-9_-]/g, '_')}`
}

export function createStreamPopoutManager(deps: StreamPopoutDeps) {
  const entries = new Map<string, PopoutEntry>()
  const pipIds = new Set<string>()
  const pipBound = new WeakSet<HTMLVideoElement>()

  const notify = (): void => {
    deps.onChanged()
  }

  const cleanupEntry = (entry: PopoutEntry, closeWin: boolean): void => {
    if (entry.closed) return
    entry.closed = true
    window.clearTimeout(entry.idleTimer)
    entries.delete(entry.id)
    try { entry.video.srcObject = null } catch { /* window already gone */ }
    if (closeWin) {
      try { if (!entry.win.closed) entry.win.close() } catch { /* ignore */ }
    }
    notify()
  }

  const paintEntry = (entry: PopoutEntry): void => {
    if (entry.closed || entry.win.closed) {
      cleanupEntry(entry, false)
      return
    }
    if (!deps.isLive(entry.id)) {
      cleanupEntry(entry, true)
      return
    }
    const name = deps.getName(entry.id) || 'Rooftop'
    if (entry.nameEl.textContent !== name) {
      entry.nameEl.textContent = name
      entry.win.document.title = `Rooftop · ${name}`
    }
    const srcLabel = deps.isMine(entry.id) ? deps.getSourceLabel(entry.id) : ''
    entry.srcEl.textContent = srcLabel
    entry.srcEl.hidden = !srcLabel

    const qual = deps.getQualityLabel(entry.id)
    entry.qualEl.textContent = qual
    entry.qualEl.hidden = !qual

    const hasAud = deps.hasAudio(entry.id)
    entry.muteBtn.hidden = !hasAud
    if (hasAud) {
      const muted = deps.isAudioMuted(entry.id)
      entry.muteBtn.classList.toggle('cut', muted)
      entry.muteBtn.title = deps.isMine(entry.id)
        ? (muted ? t.myScreenSoundOn : t.myScreenSoundOff)
        : (muted ? t.screenSoundOn : t.screenSoundOff)
      entry.muteBtn.innerHTML = icon(muted ? 'volume-x' : 'volume-2')
    }

    entry.fsBtn.title = entry.fullscreen ? t.fullScreenLeave : t.fullScreen
    entry.fsBtn.innerHTML = icon(entry.fullscreen ? 'minimize-2' : 'maximize-2')

    const stream = deps.getStream(entry.id)
    const nextTrack = stream?.getVideoTracks()[0]
    const nextTrackId = nextTrack?.id ?? ''
    if (nextTrackId && nextTrackId !== entry.trackId) {
      entry.trackId = nextTrackId
      entry.video.srcObject = stream
      void entry.video.play().catch(() => undefined)
    }
    const emptyEl = entry.win.document.getElementById('empty')
    if (emptyEl) emptyEl.hidden = Boolean(nextTrackId) && entry.video.videoWidth > 0
  }

  const open = (id: string): void => {
    const existing = entries.get(id)
    if (existing && !existing.closed && !existing.win.closed) {
      existing.win.focus()
      paintEntry(existing)
      return
    }

    const key = popoutFrameKey(id)
    const child = window.open('about:blank', key, 'popup=yes,width=1024,height=576,resizable=yes')
    if (!child) {
      deps.onBlocked()
      return
    }
    const doc = child.document
    doc.title = `Rooftop · ${deps.getName(id) || 'Stream'}`
    const style = doc.createElement('style')
    style.textContent = POPOUT_CSS
    doc.head.replaceChildren(style)

    const stage = doc.createElement('div')
    stage.className = 'stage'

    const video = doc.createElement('video')
    video.muted = true
    video.defaultMuted = true
    video.volume = 0
    video.playsInline = true
    video.autoplay = true

    const empty = doc.createElement('div')
    empty.id = 'empty'
    empty.className = 'empty'
    empty.textContent = t.shareConnecting

    const bar = doc.createElement('div')
    bar.className = 'bar'

    const who = doc.createElement('div')
    who.className = 'who'
    const live = doc.createElement('i')
    live.className = 'live'
    live.textContent = 'LIVE'
    const nameEl = doc.createElement('span')
    nameEl.className = 'name'
    const srcEl = doc.createElement('span')
    srcEl.className = 'pill'
    srcEl.hidden = true
    const qualEl = doc.createElement('span')
    qualEl.className = 'pill'
    qualEl.hidden = true
    who.append(live, nameEl, srcEl, qualEl)

    const spacer = doc.createElement('div')
    spacer.className = 'spacer'

    const acts = doc.createElement('div')
    acts.className = 'acts'

    const muteBtn = doc.createElement('button')
    muteBtn.type = 'button'
    muteBtn.className = 'btn'
    muteBtn.hidden = true

    const fsBtn = doc.createElement('button')
    fsBtn.type = 'button'
    fsBtn.className = 'btn'

    const redockBtn = doc.createElement('button')
    redockBtn.type = 'button'
    redockBtn.className = 'btn'
    redockBtn.title = t.streamRedock
    redockBtn.innerHTML = `${icon('x')}<span>${t.streamRedock}</span>`

    acts.append(muteBtn, fsBtn, redockBtn)
    bar.append(who, spacer, acts)
    stage.append(video, empty, bar)
    doc.body.replaceChildren(stage)

    const entry: PopoutEntry = {
      id,
      win: child,
      video,
      trackId: '',
      nameEl,
      srcEl,
      qualEl,
      muteBtn,
      fsBtn,
      fullscreen: false,
      idleTimer: 0,
      closed: false,
    }

    const poke = (): void => {
      stage.classList.remove('idle')
      window.clearTimeout(entry.idleTimer)
      entry.idleTimer = window.setTimeout(() => {
        if (!entry.closed && !bar.matches(':hover')) stage.classList.add('idle')
      }, 2400)
    }

    const toggleFs = (): void => {
      if (currentFullscreenElement(doc)) void exitDocumentFullscreen(doc)
      else void stage.requestFullscreen?.().catch(() => undefined)
    }

    stage.addEventListener('mousemove', poke)
    stage.addEventListener('mousedown', poke)
    bar.addEventListener('mouseenter', () => { window.clearTimeout(entry.idleTimer); stage.classList.remove('idle') })
    bar.addEventListener('mouseleave', poke)
    video.addEventListener('loadeddata', () => paintEntry(entry))
    video.addEventListener('dblclick', () => toggleFs())
    doc.addEventListener('fullscreenchange', () => {
      entry.fullscreen = Boolean(doc.fullscreenElement)
      paintEntry(entry)
    })
    muteBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      deps.toggleAudioMute(entry.id)
      paintEntry(entry)
    })
    fsBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      toggleFs()
    })
    redockBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      cleanupEntry(entry, true)
    })
    child.addEventListener('beforeunload', () => cleanupEntry(entry, false))
    child.addEventListener('pagehide', () => cleanupEntry(entry, false))

    entries.set(id, entry)
    paintEntry(entry)
    poke()
    notify()
  }

  const togglePip = async (id: string, video: HTMLVideoElement | null): Promise<void> => {
    if (!video || !document.pictureInPictureEnabled) return
    if (!pipBound.has(video)) {
      pipBound.add(video)
      video.addEventListener('enterpictureinpicture', () => { pipIds.add(id); notify() })
      video.addEventListener('leavepictureinpicture', () => { pipIds.delete(id); notify() })
    }
    try {
      if (document.pictureInPictureElement === video) {
        await document.exitPictureInPicture()
      } else {
        video.disablePictureInPicture = false
        await video.requestPictureInPicture()
      }
    } catch { /* PiP rejected or unsupported */ }
  }

  window.addEventListener('beforeunload', () => {
    for (const entry of [...entries.values()]) cleanupEntry(entry, true)
  })

  return {
    has: (id: string) => entries.has(id),
    poppedIds: () => [...entries.keys()],
    keptVisibleIds: () => [...new Set([...entries.keys(), ...pipIds])],
    inPip: (id: string) => pipIds.has(id),
    open,
    redock: (id: string) => { const e = entries.get(id); if (e) cleanupEntry(e, true) },
    close: (id: string) => { const e = entries.get(id); if (e) cleanupEntry(e, true) },
    closeAll: () => { for (const e of [...entries.values()]) cleanupEntry(e, true) },
    sync: () => { for (const e of [...entries.values()]) paintEntry(e) },
    togglePip,
  }
}
