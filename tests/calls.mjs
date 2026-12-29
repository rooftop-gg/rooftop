// What the call tests share: people with a voice of their own making, in any browser engine, and an ear that says how
// long each of the others went unheard. Heard means decrypted, decoded and not silent: packets alone prove nothing.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { firefox, webkit } from 'playwright'
import { until, wait } from './harness.mjs'

export function checks() {
  const failures = []
  const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name); return !!ok }
  const finish = () => { console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed'); process.exit(failures.length ? 1 : 0) }
  return { check, finish, failures }
}

/** The microphone of a test: three notes that sway as a voice does, the same in every engine. */
const madeUpVoice = () => {
  if (!window.MediaDevices) return
  const { getUserMedia: open } = MediaDevices.prototype
  // On the prototype: Safari may let go of `navigator.mediaDevices` and make another, without what was put on it.
  MediaDevices.prototype.getUserMedia = async function (asked) {
    if (!asked?.audio) return open.call(this, asked)
    const audio = new AudioContext({ sampleRate: 48000 })
    const [out, loud, sway, depth] = [audio.createMediaStreamDestination(), audio.createGain(), audio.createOscillator(), audio.createGain()]
    loud.gain.value = 0.1; sway.frequency.value = 3; depth.gain.value = 0.06
    sway.connect(depth).connect(loud.gain); sway.start()
    for (const pitch of [180, 360, 540]) { const one = audio.createOscillator(); one.frequency.value = pitch; one.connect(loud); one.start() }
    loud.connect(out)
    // Safari starts no sound before a press, unless the page holds a real microphone, which this one is not.
    addEventListener('pointerdown', () => { if (audio.state === 'suspended') void audio.resume() }, true)
    await audio.resume()
    ;(window.__voices ??= []).push(audio)
    // Let go of as a real one is: a browser opens fifty sounds at most, and a long test ran out of them.
    const [track] = out.stream.getAudioTracks()
    const { stop } = track
    track.stop = () => { stop.call(track); void audio.close().catch(() => undefined) }
    return out.stream
  }
}

/** Every order about the call's keys that this page sent or was given, for the day one waits for keys that never come. */
const keepOrders = () => {
  const kept = window.__orders = [`${Date.now()} -- page opened`]
  const note = (way, data) => {
    if (typeof data !== 'string' || !/"t":"(mls|welcome|voice_joined|join_voice)"/.test(data.slice(0, 4000))) return
    const { t, ...said } = JSON.parse(data)
    const short = (v) => (typeof v === 'string' && v.length > 40 ? `…${v.slice(-8)}` : Array.isArray(v) ? v.map(short) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).slice(0, 8).map(([k, one]) => [k, typeof one === 'object' ? '{}' : short(one)])) : v)
    kept.push(`${Date.now()} ${way} ${t} ${t === 'welcome' ? '' : JSON.stringify(Object.fromEntries(Object.entries(said).map(([k, v]) => [k, short(v)])))}`)
    if (kept.length > 2000) kept.splice(0, 500)
  }
  // What the page says of a voice it cannot read or get, a line for each different one in a second.
  const warn = console.warn
  let before = ''
  console.warn = (...said) => {
    const line = said.map((one) => one?.message ?? String(one)).join(' ').slice(0, 200)
    const now = `${Math.floor(Date.now() / 1000)} ${line}`
    if (now !== before && /voice|sframe|livekit|subscri/i.test(line)) kept.push(`${Date.now()} !! ${line}`)
    before = now
    warn(...said)
  }
  // What the page tells the worker that decrypts, and what this one says of it: a voice dropped there makes no error.
  const Helper = window.Worker
  window.Worker = class extends Helper {
    constructor(...args) {
      super(...args)
      if (!String(args[0]).includes('sframe')) return
      this.addEventListener('message', ({ data }) => { if (data?.kind === 'log') kept.push(`${Date.now()} ## says ${data.data.msg} ${JSON.stringify(data.data.context ?? '')}`.slice(0, 260)) })
    }

    postMessage(message, ...more) {
      const { kind, data = {} } = message ?? {}
      if (kind === 'init') message.data.loglevel = 1
      if (kind) kept.push(`${Date.now()} ## told ${kind} ${[data.participantIdentity, data.trackId, data.keyIndex, data.enabled, data.encrypted].filter((one) => one !== undefined).join(' ')}`)
      super.postMessage(message, ...more)
    }
  }
  // The lines the voices come by, and what plays them.
  const Peer = window.RTCPeerConnection
  window.__peers = []
  window.RTCPeerConnection = class extends Peer { constructor(...args) { super(...args); window.__peers.push(this) } }
  const { play } = HTMLMediaElement.prototype
  window.__played = new Set()
  HTMLMediaElement.prototype.play = function () { window.__played.add(this); return play.call(this) }
  const Line = window.WebSocket
  window.WebSocket = class extends Line {
    constructor(...args) {
      super(...args)
      this.addEventListener('message', ({ data }) => { try { note('<-', data) } catch { /* not ours */ } })
      const from = Date.now()
      let open = 0
      const where = new URL(this.url).pathname
      this.addEventListener('open', () => { open = Date.now(); if (where.startsWith('/media')) kept.push(`${open} -- line ${where} open after ${open - from} ms`) })
      this.addEventListener('close', ({ code, reason }) => kept.push(`${Date.now()} -- line ${where} closed ${code} ${reason} ${open ? `open ${Date.now() - open} ms` : `never opened, ${Date.now() - from} ms`}`))
    }

    send(data) { try { note('->', data) } catch { /* not ours */ } super.send(data) }
  }
}

/** The orders of everyone in the call since `from`, in the order they happened. */
export const orders = async (people, from = 0) => (await Promise.all(people.map(async (one) => (await one.page.evaluate(() => window.__orders).catch(() => [])).map((line) => [Number(line.slice(0, 13)), `${one.name.padEnd(5)} ${line.slice(14)}`]))))
  .flat().filter(([at]) => at >= from).sort(([a], [b]) => a - b).map(([at, said]) => `${((at - from) / 1000).toFixed(2).padStart(7)} ${said}`)

/** What comes in from each person during one second, sound packets and energy: a voice that does not come, or cannot be read. */
export const incoming = (people) => Promise.all(people.map(async (one) => {
  const now = () => one.page.evaluate(() => window.__rooftop.voice.stats()).catch(() => ({}))
  const before = await now()
  await wait(1000)
  const after = await now()
  return `${one.name.padEnd(5)} gets ${people.filter((other) => other !== one).map((other) => { const [a, b] = [before[other.placeId], after[other.placeId]]; return `${other.name}: ${b ? `${b.audio - (a?.audio ?? 0)} packets, energy ${(b.energy - (a?.energy ?? 0)).toFixed(4)}` : 'no track'}` }).join('; ')}`
}))

/** Each voice that comes in to them, from the network to the loudspeaker: where a sound that is not heard stops. */
export const wayIn = (people) => Promise.all(people.map(async (one) => {
  const said = await one.page.evaluate(async () => {
    const out = []
    for (const peer of window.__peers.filter((peer) => peer.connectionState !== 'closed')) for (const { track } of peer.getReceivers()) {
      if (track.kind !== 'audio') continue
      const got = [...(await peer.getStats(track)).values()].find((report) => report.type === 'inbound-rtp')
      const played = [...window.__played].filter((element) => element.srcObject?.getTracks().includes(track)).map((element) => `${element.paused ? 'paused' : 'playing'}${element.muted ? ' muted' : ''} at ${element.volume}, ${element.currentTime.toFixed(1)} s`)
      out.push(`${track.id} ${track.readyState}${track.muted ? ' muted' : ''}${track.enabled ? '' : ' disabled'}, ${got ? `packets ${got.packetsReceived}, out of the buffer ${got.jitterBufferEmittedCount}, samples ${got.totalSamplesReceived}, made up ${got.concealedSamples}, energy ${got.totalAudioEnergy?.toFixed(3)}` : 'nothing received'}; ${played.join(' and ') || 'played by nothing'}`)
    }
    return out
  }).catch((error) => [String(error)])
  return said.map((line) => `${one.name.padEnd(5)} ${line}`)
})).then((all) => all.flat())

/** What `startRooftop` needs when a browser runs on another machine. */
export const elsewhere = () => (process.env.ROOFTOP_WEBKIT ? { sitePort: 47361, port: 47362, apart: { ip: Object.values(networkInterfaces()).flat().find((at) => at.family === 'IPv4' && !at.internal)?.address, tcp: process.env.ROOFTOP_MEDIA_TCP } } : {})

/** Someone with a voice. `browser`: another engine than Chromium (see `engine`). */
export async function caller(r, name, { browser, viewport = { width: 1280, height: 800 }, context } = {}) {
  const one = await r.person(name, viewport, { ...(browser ? { browser, permissions: [] } : {}), context: async (c) => { await c.addInitScript(madeUpVoice); await c.addInitScript(keepOrders); await context?.(c) } })
  await one.page.evaluate(() => window.__rooftop.voice.setSettings({ noise: 'browser', autoSensitivity: false, gate: -100 }))
  return one
}

/** Their id in the place they are in, by which the others know them. */
export const placeId = (one) => one.page.evaluate(() => window.__rooftop.voiceNet.me)

/**
 * Keeps an ear on everyone in the call: for each, when they were last heard and the longest they went unheard. Time is
 * that of the ear: on a machine too busy to listen ten times a second, a late ear is no silence. So a silence ends at the
 * last time the ear heard nothing, not at the first time it hears again.
 */
export const listen = (one) => one.page.evaluate(() => {
  clearInterval(window.__earTimer)
  const ear = window.__ear = {}
  window.__earAt = performance.now()
  let busy = false
  window.__earTimer = setInterval(async () => {
    if (busy) return
    busy = true
    try {
      const stats = await window.__rooftop.voice.stats()
      const before = window.__earAt
      const now = window.__earAt = performance.now()
      for (const [id, { energy }] of Object.entries(stats)) {
        const seen = ear[id] ??= { energy, heardAt: null, worst: 0 }
        // Taken again after a cut, the count starts from zero.
        if (energy < seen.energy) seen.energy = 0
        if (energy - seen.energy > 1e-6) { if (seen.heardAt !== null) seen.worst = Math.max(seen.worst, before - seen.heardAt); seen.heardAt = now; seen.energy = energy }
      }
    } finally { busy = false }
  }, 100)
})

/** Whether they hear that person now: something came out in the last `within` ms. */
export const hears = (one, id, within = 700) => one.page.evaluate(([id, within]) => { const seen = window.__ear?.[id]; return !!seen && seen.heardAt !== null && window.__earAt - seen.heardAt < within && performance.now() - window.__earAt < 5000 }, [id, within])

/** The longest silence of that person since the last ask, in ms, the one still going on included. */
export const longestSilence = (one, id) => one.page.evaluate((id) => { const seen = window.__ear?.[id]; if (!seen || seen.heardAt === null) return Infinity; const worst = Math.max(seen.worst, window.__earAt - seen.heardAt); seen.worst = 0; return Math.round(worst) }, id)

/**
 * Waits until nothing is missing for two seconds in a row, and gives what still is when the time is up. Once is not
 * enough: after a crash the old keys still work until the first one back makes new ones, and the voices then pause.
 */
export async function steadily(missing, ms, still = 2000) {
  const end = Date.now() + ms
  for (let since = null; ;) {
    const now = await missing()
    if (now.length) since = null
    else since ??= Date.now()
    if (since && Date.now() - since >= still) return []
    // Well at last, it is given the time to prove it.
    if (!since && Date.now() > end) return now
    await wait(100)
  }
}

/** Everyone hears everyone, both ways; says who does not. */
export const allHear = (people, ms = 20_000) => steadily(async () => {
  const asked = []
  for (const one of people) for (const other of people) if (one !== other) asked.push(hears(one, other.placeId).then((ok) => (ok ? null : `${one.name} does not hear ${other.name}`), () => `${one.name}: page gone`))
  return (await Promise.all(asked)).filter(Boolean)
}, ms)

/** Into a room of the place, listening from the first word. */
export async function enter(r, one, room) {
  await r.talk(one, room)
  one.placeId = await placeId(one)
  await listen(one)
}

/**
 * Never heard in the room: Playwright mutes Chromium, Firefox plays at zero, and what it decodes is counted all the same.
 * The engines of the browsers people use: Firefox, and WebKit for Safari (in its own image where the machine lacks its
 * libraries). WebKit for Linux cannot encrypt a call: it tells nothing of Safari there. The one of a Mac is Safari's:
 * ROOFTOP_WEBKIT=ws://… reaches it (`npx playwright run-server` on the Mac). By ssh, its port is brought here, and ours
 * to it (`elsewhere`). The sound goes by this machine's address, at the port its firewall lets in: ROOFTOP_MEDIA_TCP.
 */
export async function engine(name) {
  if (name === 'firefox') return firefox.launch({ firefoxUserPrefs: { 'media.volume_scale': '0.0', 'media.navigator.permission.disabled': true, 'media.autoplay.default': 0, 'media.autoplay.blocking_policy': 0, 'media.peerconnection.ice.loopback': true, 'media.peerconnection.ice.obfuscate_host_addresses': false } })
  if (name !== 'webkit') throw new Error(`no engine named ${name}`)
  if (process.env.ROOFTOP_WEBKIT) return webkit.connect(process.env.ROOFTOP_WEBKIT)
  try { return await webkit.launch() } catch { /* its libraries are not here */ }
  const { version } = JSON.parse(readFileSync(new URL('../node_modules/playwright/package.json', import.meta.url), 'utf8'))
  const port = await new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
  const box = `rooftop-webkit-${process.pid}`
  const run = spawn('docker', ['run', '--rm', '--init', '--name', box, '--network', 'host', '--ipc', 'host', `mcr.microsoft.com/playwright:v${version}-noble`, 'npx', '-y', `playwright@${version}`, 'run-server', '--host', '127.0.0.1', '--port', String(port)], { stdio: ['ignore', 'pipe', 'ignore'] })
  const stop = () => spawn('docker', ['rm', '-f', box], { stdio: 'ignore' })
  process.on('exit', stop)
  await until(() => new Promise((resolve) => { run.stdout.on('data', (said) => { if (String(said).includes('Listening')) resolve(true) }); setTimeout(resolve, 60_000, true) }), 60_000)
  return webkit.connect(`ws://127.0.0.1:${port}/`)
}
