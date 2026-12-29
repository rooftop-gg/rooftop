import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { createWatchController } from './watch-ui'
import type { Channel, WatchClientOp, WatchState } from '../../shared/protocol'

interface FakeWindowListener {
  (ev: { source?: unknown; origin?: string; data?: unknown }): void
}

class FakeClassList {
  private set = new Set<string>()
  constructor(initial = '') {
    for (const part of initial.split(/\s+/).filter(Boolean)) this.set.add(part)
  }
  add(...names: string[]) { for (const n of names) this.set.add(n) }
  remove(...names: string[]) { for (const n of names) this.set.delete(n) }
  toggle(name: string, force?: boolean) {
    if (force === undefined) {
      if (this.set.has(name)) { this.set.delete(name); return false }
      this.set.add(name); return true
    }
    if (force) this.set.add(name)
    else this.set.delete(name)
    return force
  }
  contains(name: string) { return this.set.has(name) }
}

class FakeElement {
  tagName: string
  className = ''
  classList: FakeClassList
  children: FakeElement[] = []
  parentElement: FakeElement | null = null
  dataset: Record<string, string> = {}
  style: Record<string, unknown> & { setProperty: (k: string, v: string) => void } = {
    cssText: '',
    setProperty(k: string, v: string) { (this as Record<string, unknown>)[k] = v },
  }
  hidden = false
  textContent = ''
  private _innerHTML = ''
  get innerHTML() { return this._innerHTML }
  set innerHTML(v: string) {
    this._innerHTML = v
    this.children = []
    if (v.includes('<span>')) {
      const span = new FakeElement('span')
      span.parentElement = this
      this.children.push(span)
    }
  }
  title = ''
  type = ''
  value = ''
  src = ''
  href = ''
  target = ''
  rel = ''
  allow = ''
  allowFullscreen = false
  referrerPolicy = ''
  autocomplete = ''
  spellcheck = false
  placeholder = ''
  min = ''
  max = ''
  clientWidth = 1000
  isConnected = true
  posted: string[] = []
  contentWindow: { postMessage: (msg: string, target: string) => void } | null = null
  private listeners = new Map<string, Array<(ev: unknown) => void>>()

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    this.classList = new FakeClassList()
    if (this.tagName === 'IFRAME') {
      this.contentWindow = {
        postMessage: (msg: string) => { this.posted.push(msg) },
      }
    }
  }
  get childElementCount() { return this.children.length }
  get firstChild() { return this.children[0] ?? null }
  get lastElementChild() { return this.children[this.children.length - 1] ?? null }
  setAttribute(_k: string, _v: string) {}
  append(...nodes: Array<FakeElement | FakeFragment>) {
    for (const node of nodes) {
      if (node instanceof FakeFragment) {
        this.append(...node.children)
      } else {
        if (node.parentElement) node.remove()
        node.parentElement = this
        this.children.push(node)
      }
    }
  }
  prepend(node: FakeElement) {
    if (node.parentElement) node.remove()
    node.parentElement = this
    this.children.unshift(node)
  }
  replaceChildren(...nodes: Array<FakeElement | FakeFragment>) {
    for (const c of this.children) c.parentElement = null
    this.children = []
    this.append(...nodes)
  }
  remove() {
    if (!this.parentElement) return
    const idx = this.parentElement.children.indexOf(this)
    if (idx >= 0) this.parentElement.children.splice(idx, 1)
    this.parentElement = null
  }
  addEventListener(ev: string, fn: (e: unknown) => void) {
    const list = this.listeners.get(ev) ?? []
    list.push(fn)
    this.listeners.set(ev, list)
  }
  dispatch(ev: string, payload: unknown = {}) {
    for (const fn of this.listeners.get(ev) ?? []) fn(payload)
  }
  focus() {}
  querySelector(sel: string): FakeElement | null {
    const match = (el: FakeElement): boolean => {
      if (sel.startsWith('.')) return el.className.split(/\s+/).includes(sel.slice(1))
      return el.tagName.toLowerCase() === sel.toLowerCase()
    }
    for (const child of this.children) {
      if (match(child)) return child
      const found = child.querySelector(sel)
      if (found) return found
    }
    return null
  }
}

class FakeFragment {
  children: FakeElement[] = []
  append(...nodes: FakeElement[]) { this.children.push(...nodes) }
}

function installFakeDom() {
  const origDocument = globalThis.document
  const origWindow = globalThis.window
  const origLocation = globalThis.location
  const origRO = globalThis.ResizeObserver
  const origElement = globalThis.Element

  const windowListeners = new Map<string, FakeWindowListener[]>()
  const docListeners = new Map<string, Array<() => void>>()
  const body = new FakeElement('body')

  const fakeDoc = {
    hidden: false,
    fullscreenElement: null,
    body,
    head: new FakeElement('head'),
    createElement: (tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeFragment(),
    getElementById: () => null,
    addEventListener: (ev: string, fn: () => void) => {
      const list = docListeners.get(ev) ?? []
      list.push(fn)
      docListeners.set(ev, list)
    },
  }
  const fakeWin = {
    innerWidth: 1280,
    addEventListener: (ev: string, fn: FakeWindowListener) => {
      const list = windowListeners.get(ev) ?? []
      list.push(fn)
      windowListeners.set(ev, list)
    },
  }

  ;(globalThis as unknown as { document: unknown }).document = fakeDoc
  ;(globalThis as unknown as { window: unknown }).window = fakeWin
  ;(globalThis as unknown as { location: unknown }).location = { origin: 'https://rooftop.gg', protocol: 'https:', hostname: 'rooftop.gg' }
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = undefined
  ;(globalThis as unknown as { Element: unknown }).Element = undefined

  return {
    emitMessage(source: unknown, data: unknown, origin = 'https://www.youtube-nocookie.com') {
      for (const fn of windowListeners.get('message') ?? []) {
        fn({ source, origin, data: JSON.stringify(data) })
      }
    },
    restore() {
      ;(globalThis as unknown as { document: unknown }).document = origDocument
      ;(globalThis as unknown as { window: unknown }).window = origWindow
      ;(globalThis as unknown as { location: unknown }).location = origLocation
      ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = origRO
      ;(globalThis as unknown as { Element: unknown }).Element = origElement
    },
  }
}

const mkRoom = (id: string, watch?: WatchState): Channel => ({
  id,
  name: 'Español',
  kind: 'voice',
  position: 0,
  ...(watch ? { watch } : {}),
})

afterEach(() => {
  setSystemTime()
})

describe('createWatchController sync, auto-join, rewind, and reconnect invariants', () => {
  test('starting a video keeps player auto-mounted across picker-close repaint and starts cleanly at 0:00', () => {
    const dom = installFakeDom()
    const baseNow = 1_797_800_000_000
    setSystemTime(baseNow)
    try {
      const sent: Array<{ channelId: string; op: WatchClientOp }> = []
      let pickerOpen = true
      const host = new FakeElement('div')
      const parent = new FakeElement('div')
      parent.append(host)

      const ctrl = createWatchController({
        lang: () => 'en',
        tr: (_fr, en) => en,
        icon: () => '<svg></svg>',
        sendWatch: (channelId, op) => sent.push({ channelId, op }),
        sendRadio: () => {},
        radioSnapshot: () => ({ roomId: null, roomName: '', radio: null, status: 'idle', volume: 1, muted: false, deafened: false }),
        onRadioListen: () => {},
        onRadioSetVolume: () => {},
        onRadioToggleMute: () => {},
        onRadioRetry: () => {},
        onRadioDisconnectLocal: () => {},
        onRadioStopRoom: () => {},
        toggleMuteOnJoin: () => {},
        canLeadRoom: () => true,
        isOpenHub: () => false,
        voiceChannelId: () => 'room-es',
        notify: () => {},
      })

      const closePicker = () => {
        pickerOpen = false
        // Synchronous repaint BEFORE server echoes `room.watch` (previously wiped joinedWatch!)
        ctrl.render(host as unknown as HTMLElement, mkRoom('room-es'), pickerOpen, closePicker)
      }

      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es'), pickerOpen, closePicker)
      // Switch launcher tab to YouTube/Twitch and submit URL
      const tabs = host.querySelector('.wt-tabs')!
      tabs.children[1]!.dispatch('click')
      const form = host.querySelector('.wt-form')!
      const input = form.querySelector('.wt-input')!
      input.value = 'https://www.youtube.com/watch?v=2g5Hz17C4is'
      form.dispatch('submit', { preventDefault: () => {} })

      expect(sent).toEqual([{ channelId: 'room-es', op: { op: 'start', videoId: '2g5Hz17C4is' } }])

      // Server echoes watch 1.5s later
      setSystemTime(baseNow + 1500)
      const activeWatch: WatchState = {
        videoId: '2g5Hz17C4is',
        title: "Shaggy - It Wasn't Me (Video)",
        playing: true,
        atMs: 0,
        updatedAt: baseNow,
        by: 'JLAT',
        queue: [],
      }
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', activeWatch), false, closePicker)

      const iframe = host.querySelector('iframe')
      expect(iframe).not.toBeNull()
      // Fresh start (< 3s) omits `&start=` so playback always begins cleanly at 0:00
      expect(iframe!.src).toContain('/embed/2g5Hz17C4is?')
      expect(iframe!.src).not.toContain('start=')

      // Player starts playing at 0.2s after 4s of iframe loading -> starter anchors room clock to 0:00 instead of jumping to 0:04.
      setSystemTime(baseNow + 4000)
      dom.emitMessage(iframe!.contentWindow, { event: 'infoDelivery', info: { playerState: 1, currentTime: 0.2 } })
      expect(sent.at(-1)).toEqual({ channelId: 'room-es', op: { op: 'seek', atMs: 200 } })

      const anchoredWatch: WatchState = { ...activeWatch, atMs: 200, updatedAt: baseNow + 4000 }
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', anchoredWatch), false, closePicker)

      // Unrelated room repaints with the same WatchState must NOT spam seekTo/playVideo/pauseVideo or block manual rewind.
      setSystemTime(baseNow + 9000)
      dom.emitMessage(iframe!.contentWindow, { event: 'infoDelivery', info: { playerState: 1, currentTime: 5.2 } })
      iframe!.posted.length = 0
      for (let i = 0; i < 4; i += 1) {
        setSystemTime(baseNow + 9000 + i * 250)
        ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', anchoredWatch), false, closePicker)
      }
      expect(iframe!.posted.some((m) => m.includes('seekTo') || m.includes('playVideo') || m.includes('pauseVideo'))).toBe(false)

      // User rewinds from 5.2s back to 0.0s -> must emit seek(0) and NOT snap back to 5s!
      setSystemTime(baseNow + 10_200)
      dom.emitMessage(iframe!.contentWindow, { event: 'infoDelivery', info: { playerState: 1, currentTime: 0.0 } })
      expect(sent.at(-1)).toEqual({ channelId: 'room-es', op: { op: 'seek', atMs: 0 } })

      // Stale room repaint arriving before server echoes seek(0) must NOT snap iframe back to 5s.
      setSystemTime(baseNow + 10_400)
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', anchoredWatch), false, closePicker)
      expect(iframe!.posted.some((m) => m.includes('seekTo'))).toBe(false)

      // Healthy player whose last infoDelivery was 2s ago (still in sync once sample age is counted) must NOT get spurious seekTo.
      const rewoundWatch: WatchState = { ...anchoredWatch, atMs: 0, updatedAt: baseNow + 10_500 }
      setSystemTime(baseNow + 10_500)
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', rewoundWatch), false, closePicker)
      setSystemTime(baseNow + 12_500)
      dom.emitMessage(iframe!.contentWindow, { event: 'infoDelivery', info: { playerState: 1, currentTime: 2.0 } })
      setSystemTime(baseNow + 14_500)
      iframe!.posted.length = 0
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', rewoundWatch), false, closePicker)
      expect(iframe!.posted.some((m) => m.includes('"func":"seekTo"'))).toBe(false)

      // Player genuinely stalls at 2.0s while wall-clock reaches baseNow + 16_500 (expectedSec = 6.0s -> 4.0s behind!)
      setSystemTime(baseNow + 16_500)
      dom.emitMessage(iframe!.contentWindow, { event: 'infoDelivery', info: { playerState: 1, currentTime: 2.0 } })
      iframe!.posted.length = 0
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', rewoundWatch), false, closePicker)
      expect(iframe!.posted.some((m) => m.includes('"func":"seekTo"') && m.includes('6'))).toBe(true)

      // Player stuck paused (state 2) while room is playing gets recovered once suppressUntil expires.
      setSystemTime(baseNow + 17_000)
      dom.emitMessage(iframe!.contentWindow, { event: 'infoDelivery', info: { playerState: 2, currentTime: 6.5 } })
      setSystemTime(baseNow + 18_500)
      iframe!.posted.length = 0
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', rewoundWatch), false, closePicker)
      expect(iframe!.posted.some((m) => m.includes('"func":"playVideo"'))).toBe(true)

      // Hidden tab must NEVER auto-resume a paused YouTube player (YouTube ToS).
      ;(globalThis.document as unknown as { hidden: boolean }).hidden = true
      setSystemTime(baseNow + 20_500)
      iframe!.posted.length = 0
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', rewoundWatch), false, closePicker)
      expect(iframe!.posted.some((m) => m.includes('"func":"playVideo"'))).toBe(false)
      ;(globalThis.document as unknown as { hidden: boolean }).hidden = false

      ctrl.hide()
    } finally {
      dom.restore()
    }
  })

  test('server reconnect keeps user joined in Watch Together without kicking back to Watch button', () => {
    const dom = installFakeDom()
    const baseNow = 1_797_800_100_000
    setSystemTime(baseNow)
    try {
      let voiceCh: string | null = 'room-es'
      let reconnecting = false
      const host = new FakeElement('div')
      const parent = new FakeElement('div')
      parent.append(host)

      const ctrl = createWatchController({
        lang: () => 'en',
        tr: (_fr, en) => en,
        icon: () => '<svg></svg>',
        sendWatch: () => {},
        sendRadio: () => {},
        radioSnapshot: () => ({ roomId: null, roomName: '', radio: null, status: 'idle', volume: 1, muted: false, deafened: false }),
        onRadioListen: () => {},
        onRadioSetVolume: () => {},
        onRadioToggleMute: () => {},
        onRadioRetry: () => {},
        onRadioDisconnectLocal: () => {},
        onRadioStopRoom: () => {},
        toggleMuteOnJoin: () => {},
        canLeadRoom: () => true,
        isOpenHub: () => false,
        isReconnecting: () => reconnecting,
        voiceChannelId: () => voiceCh,
        notify: () => {},
      })

      const watch: WatchState = {
        videoId: '2g5Hz17C4is',
        title: "Shaggy - It Wasn't Me (Video)",
        playing: true,
        atMs: 215_000,
        updatedAt: baseNow,
        by: 'JLAT',
        queue: [{ id: 'q1', videoId: 'M7lc1UVf-VE', title: 'Next Track', addedBy: 'JLAT' }],
      }
      // User clicks Watch button to opt in
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', watch), false, () => {})
      expect(host.querySelector('iframe')).toBeNull()
      const watchBtn = host.querySelector('.b-main')!
      watchBtn.dispatch('click')
      expect(host.querySelector('iframe')).not.toBeNull()

      // Transient server deploy restart: voice drops + room.watch briefly absent while reconnecting=true
      reconnecting = true
      voiceCh = null
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es'), false, () => {})

      // Server finishes restart and restores persisted Watch session
      reconnecting = false
      voiceCh = 'room-es'
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', watch), false, () => {})
      expect(host.querySelector('iframe')).not.toBeNull()

      // If reconnect finishes WITHOUT rejoining voice (voice stays null), strict opt-in clears joinedWatch immediately.
      reconnecting = true
      voiceCh = null
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', watch), false, () => {})
      expect(host.querySelector('iframe')).not.toBeNull()
      reconnecting = false
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-es', watch), false, () => {})
      expect(host.querySelector('iframe')).toBeNull()

      ctrl.hide()
    } finally {
      dom.restore()
    }
  })

  test('YouTube player volume change syncs to Rooftop and survives subsequent room seeks without resetting to 100%', () => {
    const dom = installFakeDom()
    const baseNow = 1_776_000_000_000
    setSystemTime(baseNow)
    try {
      const host = new FakeElement('div')
      const ctrl = createWatchController({
        lang: () => 'en',
        tr: (_fr, en) => en,
        icon: () => '',
        sendWatch: () => {},
        sendRadio: () => {},
        radioSnapshot: () => ({ playing: false, loading: false, muted: false, volume: 0.7, station: null, error: null }),
        onRadioListen: () => {},
        onRadioSetVolume: () => {},
        onRadioToggleMute: () => {},
        onRadioRetry: () => {},
        onRadioDisconnectLocal: () => {},
        onRadioStopRoom: () => {},
        toggleMuteOnJoin: () => {},
        canLeadRoom: () => true,
        isOpenHub: () => false,
        voiceChannelId: () => 'room-vol',
        notify: () => {},
      })

      const watch: WatchState = {
        videoId: '2g5Hz17C4is',
        title: 'Volume Persist Test',
        playing: true,
        atMs: 10_000,
        updatedAt: baseNow,
        by: 'Nira',
        queue: [],
      }
      ctrl.render(host as unknown as HTMLElement, mkRoom('room-vol', watch), false, () => {})
      host.querySelector('.b-main')!.dispatch('click')
      const iframe = host.querySelector('iframe')!
      expect(iframe).not.toBeNull()

      // Advance past initial mount audio suppression window and simulate user lowering YouTube's built-in slider to 25%
      setSystemTime(baseNow + 2_000)
      dom.emitMessage(iframe.contentWindow, { event: 'infoDelivery', info: { volume: 25, muted: false } })

      // Header slider should immediately reflect 25%
      const pctEl = host.querySelector('.wt-vol-pct')
      expect(pctEl?.textContent).toBe('25%')

      // Now someone seeks forward in the video (server pushes new atMs + updatedAt)
      const beforeSeekCount = iframe.posted.length
      setSystemTime(baseNow + 7_000)
      ctrl.render(
        host as unknown as HTMLElement,
        mkRoom('room-vol', { ...watch, atMs: 90_000, updatedAt: baseNow + 7_000 }),
        false,
        () => {},
      )
      const afterSeekMsgs = iframe.posted.slice(beforeSeekCount).map((raw) => JSON.parse(raw) as { func?: string; args?: unknown[] })
      // Seek must happen, and NEVER send setVolume([100])
      expect(afterSeekMsgs.some((m) => m.func === 'seekTo')).toBe(true)
      expect(afterSeekMsgs.some((m) => m.func === 'setVolume' && Array.isArray(m.args) && m.args[0] === 100)).toBe(false)
      expect(host.querySelector('.wt-vol-pct')?.textContent).toBe('25%')

      ctrl.hide()
    } finally {
      dom.restore()
    }
  })
})
