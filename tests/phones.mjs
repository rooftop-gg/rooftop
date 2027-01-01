// The iPhone and Android apps, photographed: each one against its own agreed photos (tests/phones/<phone>/), so a change
// of look is seen before it ships, and accepted on purpose. Both follow their system's navigation: they are never
// compared with each other, only their colours are, to shared/design/tokens.json.
//
//   node tests/phones.mjs android | ios            compares, writes what differs in dist/shots/phones/<phone>/
//   node tests/phones.mjs android | ios --accept   the photos of this run become the agreed ones
//   ... --only=call,home                           these photos alone, without the colours
//   ... --straight                                 the call's line goes straight to the media server, as on rooftop.gg
//   node tests/phones.mjs android --on=<serial>    a call from a real phone on USB, with its real microphone
//
// On a real phone nothing is looked at and nothing is pressed: no photo, no setting changed, the phone may stay locked.
// The test app sits beside the Rooftop of its owner and leaves at the end. In use, the phone is left alone.
//
// The apps are debug builds given by path (ROOFTOP_APK, ROOFTOP_APP: the .app folder built for the simulator). Android
// runs in an emulator here (AVD ROOFTOP_AVD, Rooftop_Pixel by default). The iPhone runs in a simulator here on a Mac, or
// on the Mac named by ROOFTOP_MAC, over ssh; ROOFTOP_IPHONE names another model (« iPad (A16) »), whose
// photos are not compared. Everything they talk to is thrown away at the end.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { CODE } from './account-service.mjs'
import { startRooftop, turn, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const [phone, ...flags] = process.argv.slice(2)
if (!['android', 'ios'].includes(phone)) { console.error('usage: node tests/phones.mjs android|ios [--accept]'); process.exit(2) }
const real = flags.find((flag) => flag.startsWith('--on='))?.slice(5)
if (real && phone !== 'android') { console.error('--on is for an Android phone'); process.exit(2) }
const accept = flags.includes('--accept')
const only = real ? ['call'] : flags.find((flag) => flag.startsWith('--only='))?.slice(7).split(',')
const wanted = (name) => !only || only.includes(name)
const shots = join(root, 'dist', 'shots', 'phones', phone)
const agreed = join(root, 'tests', 'phones', phone)
mkdirSync(shots, { recursive: true })
mkdirSync(agreed, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
// Never the blocking kind: the account service of the test lives in this very process, and must answer meanwhile.
const run = (file, args, { input } = {}) => new Promise((resolve, reject) => {
  const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'] })
  const [out, said] = [[], []]
  child.stdout.on('data', (d) => out.push(d))
  child.stderr.on('data', (d) => said.push(d))
  child.once('error', reject)
  child.once('close', (code) => (code ? reject(new Error(`${file} ${args.at(-1)}: ${Buffer.concat(said).toString().slice(0, 400)}`)) : resolve(Buffer.concat(out))))
  child.stdin.end(input)
})
const EMAIL = 'mia@example.com'

// ---- the two phones, driven the same way: open(cookie), go(address), shot(), close()

async function android(desk, site) {
  const sdk = process.env.ANDROID_HOME ?? join(homedir(), 'Android', 'Sdk')
  const serial = real ?? 'emulator-5584'
  const app = 'gg.rooftop.Rooftop.essai'
  const opens = 'rooftop_debug_open'
  const adb = (args, options) => run(join(sdk, 'platform-tools', 'adb'), ['-s', serial, ...args], options)
  const shell = async (line) => (await adb(['shell', line])).toString()
  const up = async () => (await shell('getprop sys.boot_completed')).trim() === '1'
  let emulator
  if (real) {
    const [power, lock] = [await shell('dumpsys power'), await shell('dumpsys window')]
    if (/mWakefulness=Awake/.test(power) && !/isKeyguardShowing=true/.test(lock)) throw new Error('someone is using this phone: nothing was done')
  } else if (!await up().catch(() => false)) {
    // `-read-only` lets the test AVD boot cleanly on port 5584 even if another session already opened the same AVD on 5554.
    emulator = spawn(join(sdk, 'emulator', 'emulator'), ['-avd', process.env.ROOFTOP_AVD ?? 'Rooftop_Pixel', '-port', '5584', '-read-only', '-no-window', '-no-audio', '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-no-snapshot'], { stdio: ['ignore', 'pipe', 'pipe'] })
    let emuLog = ''
    let emuClosed = ''
    const keepEmu = (chunk) => { emuLog = (emuLog + chunk.toString()).slice(-1500) }
    emulator.stdout?.on('data', keepEmu)
    emulator.stderr?.on('data', keepEmu)
    emulator.once('close', (code, signal) => { emuClosed = `exit=${code ?? 'null'} signal=${signal ?? 'none'}` })
    // Poll adb once per second (not every 150ms) and allow up to 240s for cold Android 16 boot under host load.
    let booted = false
    for (const end = Date.now() + 240_000; Date.now() < end && !emuClosed;) {
      if (await up().catch(() => false)) { booted = true; break }
      await wait(1000)
    }
    if (!booted) {
      emulator.kill('SIGKILL')
      const tail = emuLog.trim().split('\n').slice(-6).join(' | ')
      throw new Error(`the emulator did not start${emuClosed ? ` (${emuClosed})` : ''}${tail ? `: ${tail}` : ''}`)
    }
    // Started is not ready: its own system still loads, and draws nothing meanwhile.
    await until(async () => Number((await shell('cat /proc/loadavg')).split(' ')[0]) < 4, 45_000)
  }
  // Every debug build is signed with a key of its own: the one before leaves first.
  await adb(['uninstall', app]).catch(() => undefined)
  await adb(['install', '-g', process.env.ROOFTOP_APK])
  await shell(`pm grant ${app} android.permission.POST_NOTIFICATIONS`)
  if (!real) await shell(`cmd locale set-app-locales ${app} --locales fr-FR`)
  // A slow machine makes the emulator's own system complain, over the app: its boxes stay away.
  if (!real) await shell('settings put global hide_error_dialogs 1; settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global animator_duration_scale 0; settings put secure show_ime_with_hard_keyboard 0; svc power stayon true; wm dismiss-keyguard')
  for (const port of [desk, site]) await adb(['reverse', `tcp:${port}`, `tcp:${port}`])
  const start = (args) => shell(`am start -W -n ${app}/gg.rooftop.Rooftop.MainActivity ${args}`)
  const place = async (label, only) => {
    await shell('rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml').catch(() => undefined)
    // A button of the call is its round picture (content-desc), not the word under it.
    return [...(await shell('cat /sdcard/ui.xml').catch(() => '')).matchAll(new RegExp(`${only ?? '(?:text|content-desc)'}="${label}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`, 'g'))].at(-1)
  }
  // Back leaves the app when nothing covers its tabs: only from a conversation or a room, and a slow start is waited for.
  let covered = false
  const press = async (label, only) => {
    if (covered && !await place(label, only)) { await shell('input keyevent 4'); await wait(900) }
    covered = false
    let at
    if (!await until(async () => (at = await place(label, only)), 20_000)) throw new Error(`no ${label} on the screen`)
    const [, x0, y0, x1, y1] = at
    await shell(`input tap ${(Number(x0) + Number(x1)) / 2} ${(Number(y0) + Number(y1)) / 2}`)
  }
  return {
    signInPage: () => start(`--es rooftop_debug_site http://127.0.0.1:${site} --es rooftop_debug_front http://new.localhost:${desk}`),
    open: (cookie) => start(`--es rooftop_debug_site http://127.0.0.1:${site} --es rooftop_debug_front http://new.localhost:${desk} --es rooftop_debug_cookie '${cookie}'`),
    // A tab is pressed, as a finger does; a conversation or a room opens as from its notification.
    go: async (where) => {
      if (/^(dm|room):/.test(where)) { covered = true; return start(`--es ${opens} '${where}'`) }
      await press({ home: 'Accueil', servers: 'Serveurs', messages: 'Messages', profile: 'Profil' }[where])
    },
    light: () => start('--es rooftop_debug_theme paper'),
    dark: () => start('--es rooftop_debug_theme obsidian'),
    // As from the button of its notification: the app calls by itself once it knows its friends.
    call: (id) => start(`--es ${opens} 'call_answer:${id}'`),
    /** The button of the call, by its name, then what Android asks: the whole screen, yes. */
    press,
    share: async () => {
      await press('Écran', 'content-desc')
      if (await until(() => place('(?:A single app|Une seule application|Share one app|Partager une application)'), 4000)) {
        await press('(?:A single app|Une seule application|Share one app|Partager une application)')
        await press('(?:Entire screen|Écran entier|Share entire screen|Partager tout l\'écran)')
      }
      await press('(?:Start|Démarrer|Start now|Commencer|Share screen|Partager l\'écran|Next|Suivant)')
    },
    turn: (on) => shell(`settings put system accelerometer_rotation 0; settings put system user_rotation ${on ? 1 : 0}`),
    /** Something that moves on the whole screen: the shade comes down and goes up. */
    move: async () => { for (let i = 0; i < 6; i += 1) { await shell('input swipe 540 5 540 1900 400'); await shell('input swipe 540 1900 540 100 400') } },
    /** From the notification of the call, the app being behind another. */
    stopFromShade: async () => {
      await shell('input keyevent 3; sleep 1; cmd statusbar expand-notifications')
      await wait(2000)
      // The third button of the call, by its place: its clock ticks, and a screen that never rests is not read by name.
      await shell('input tap 874 857')
      await wait(500)
      await shell('cmd statusbar collapse')
      await start('')
    },
    services: () => shell(`dumpsys activity services ${app}`),
    /** The loudest of the last second the app heard in the call, once decrypted. */
    heard: async () => Number([...(await shell('logcat -d -s RooftopTest')).matchAll(/heard peak=(\d+)/g)].at(-1)?.[1] ?? 0),
    shot: async () => adb(['exec-out', 'screencap', '-p']),
    close: async () => {
      await shell(`am force-stop ${app}`).catch(() => undefined)
      if (real) { await adb(['uninstall', app]).catch(() => undefined); for (const port of [desk, site]) await adb(['reverse', '--remove', `tcp:${port}`]).catch(() => undefined) }
      if (emulator) {
        const gone = new Promise((resolve) => emulator.once('exit', resolve))
        await adb(['emu', 'kill']).catch(() => emulator.kill())
        await Promise.race([gone, wait(15_000)])
        emulator.kill('SIGKILL')
      }
    },
  }
}

async function ios(desk, site) {
  const mac = process.env.ROOFTOP_MAC
  const app = 'gg.rooftop.Rooftop'
  const model = process.env.ROOFTOP_IPHONE
  const device = model ? `Rooftop photos ${model.replace(/[()]/g, '')}` : 'Rooftop photos'
  const quoted = (text) => `'${text.replaceAll("'", `'\\''`)}'`
  const on = (line, options) => (mac ? run('ssh', ['-o', 'BatchMode=yes', mac, line], options) : run('sh', ['-c', line], options))
  const said = async (line) => (await on(line)).toString()
  // A phone of our own, so nobody's open simulator is touched.
  let id = new RegExp(`${device} \\(([0-9A-F-]{36})\\)`).exec(await said('xcrun simctl list devices available'))?.[1]
  id ??= (await said(`xcrun simctl create ${quoted(device)} ${quoted(model ?? 'iPhone 17')}`)).trim()
  let tunnel
  const folder = `/tmp/rooftop-photos-${desk}/App.app`
  if (mac) {
    // Dedicated non-multiplexed SSH tunnel so `~/.ssh/config` ControlMaster sockets never reject or orphan `-R` forwards.
    tunnel = spawn('ssh', ['-N', '-o', 'BatchMode=yes', '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'ServerAliveInterval=15', '-o', 'ExitOnForwardFailure=yes', '-R', `${desk}:127.0.0.1:${desk}`, '-R', `${site}:127.0.0.1:${site}`, mac], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (!await until(async () => /"signedIn"/.test((await on(`curl -s -m 3 http://127.0.0.1:${site}/account; curl -s -m 3 http://127.0.0.1:${desk}/api/info`)).toString()), 10_000)) {
      tunnel.kill()
      throw new Error('the Mac does not reach the test server')
    }
  }
  await on(`mkdir -p ${folder} && tar xzf - -C ${folder}`, { input: await run('tar', ['czf', '-', '--exclude=._*', '-C', process.env.ROOFTOP_APP, '.']) })
  // Its plain requests to a name under localhost are refused by the system, and the home then has nothing to catch up on:
  // allowed in this copy alone, never in the app that ships.
  await on(`plutil -replace NSAppTransportSecurity -json '{"NSAllowsLocalNetworking":true,"NSExceptionDomains":{"localhost":{"NSIncludesSubdomains":true,"NSExceptionAllowsInsecureHTTPLoads":true}}}' ${folder}/Info.plist && codesign -f -s - --preserve-metadata=entitlements ${folder}`)
  const sim = (line) => said(`xcrun simctl ${line}`)
  try { await sim(`boot ${id}`) } catch { /* already up */ }
  await sim(`bootstatus ${id} -b`)
  await sim(`status_bar ${id} override --time 10:24 --batteryState discharging --batteryLevel 100 --wifiBars 3 --cellularMode active --cellularBars 4`)
  await sim(`ui ${id} appearance dark`)
  await sim(`ui ${id} content_size large`)
  try { await sim(`uninstall ${id} ${app}`) } catch { /* not there */ }
  await sim(`install ${id} ${quoted(folder)}`)
  await sim(`privacy ${id} grant microphone ${app}`)
  // By their names: the pass an account gives is for one server, and a Mac knows the names under localhost.
  const start = (more = '') => said(`SIMCTL_CHILD_ROOFTOP_DEBUG_SITE_URL=http://127.0.0.1:${site} SIMCTL_CHILD_ROOFTOP_DEBUG_FRONT_URL=http://new.localhost:${desk} SIMCTL_CHILD_ROOFTOP_DEBUG_HUB_URL=http://hub.localhost:${desk} ${more} xcrun simctl launch --terminate-running-process ${id} ${app} -AppleLanguages '(fr)' -AppleLocale fr_FR -rooftop.ios.themeChoice ${theme}`)
  let [session, theme] = ['', 'obsidian']
  const heardFile = async () => `${(await sim(`get_app_container ${id} ${app} data`)).trim()}/Documents/heard.txt`
  return {
    signInPage: () => start(),
    open: (cookie) => { session = `SIMCTL_CHILD_ROOFTOP_DEBUG_SESSION_COOKIE=${quoted(cookie)}`; return start(session) },
    // Opened again on that screen: the simulator has no finger of its own.
    go: (where) => start(`${session} SIMCTL_CHILD_ROOFTOP_DEBUG_ROUTE=${quoted(where)}`),
    // The session kept by the phone, and nobody to say it is still good.
    cut: () => start('SIMCTL_CHILD_ROOFTOP_DEBUG_SITE_URL=http://127.0.0.1:9 SIMCTL_CHILD_ROOFTOP_DEBUG_FRONT_URL=http://127.0.0.1:9'),
    light: () => { theme = 'paper' },
    dark: () => { theme = 'obsidian' },
    // A Mac may have no microphone: the app makes a note of its own and sends it.
    call: (id) => start(`${session} SIMCTL_CHILD_ROOFTOP_DEBUG_SOUND=1 SIMCTL_CHILD_ROOFTOP_DEBUG_FULLSCREEN=1 SIMCTL_CHILD_ROOFTOP_DEBUG_ROUTE=${quoted(`call:${id}`)}`),
    heard: async () => Number(await said(`cat ${quoted(await heardFile())} 2>/dev/null || echo 0`)),
    // A busy Mac misses a photo now and then: asked again.
    shot: async () => { let png; await until(async () => { png = await on(`f=/tmp/rooftop-photos-${desk}.png; xcrun simctl io ${id} screenshot --type=png $f >/dev/null 2>&1 && cat $f && rm $f`); return png.length > 0 }, 15_000); return png },
    close: async () => { await sim(`shutdown ${id}`); await on(`rm -rf /tmp/rooftop-photos-${desk}`); tunnel?.kill() },
  }
}

// ---- a photo against the agreed one, at half size: enough to see a corner, a colour or a word move

const half = async (png) => {
  const { width } = await sharp(png).metadata()
  return sharp(png).resize(Math.round(width / 2)).removeAlpha()
}
/** How much of the screen may differ: the edge of a letter drawn otherwise, never a line, an icon or a tint. */
const SAME = 0.0004
/** What is never the same, hidden: the hour and the network on Android (the simulator holds them still on the iPhone), and
 * the version under the door, the count of a call's keys and the light on the glass above a share on the iPhone. In parts of the screen: from, to. */
const hidden = (name) => [...(phone === 'android' ? [[0, 0.045]] : []), ...(name === 'sign-in' ? [phone === 'ios' ? [0.705, 0.735] : [0.635, 0.67]] : []), ...(name === 'call' && phone === 'ios' ? [[0.155, 0.205]] : []), ...(name === 'share' ? [[0.085, 0.205]] : [])]
/** The lines of a conversation on the iPhone stand a pixel higher or not, as the list has scrolled to its end or was only
 * laid out: moved by that much, and all together, they are the same. From under the title to where one writes. */
const LINES = [0.14, 0.89]
const drifts = (name) => (phone === 'ios' && ['conversation', 'conversation-light', 'room'].includes(name) ? [0, 1, -1] : [0])
const worn = { obsidian: new Map(), paper: new Map() }
/** Says true once the matter is settled; false asks for another photo, while there is patience left. */
async function compare(name, png, patience) {
  const recordPalette = async () => {
    const seen = worn[name.endsWith('-light') ? 'paper' : 'obsidian']
    const whole = await sharp(png).removeAlpha().raw().toBuffer()
    for (let i = 0; i < whole.length; i += 3) { const c = (whole[i] << 16) | (whole[i + 1] << 8) | whole[i + 2]; seen.set(c, (seen.get(c) ?? 0) + 1) }
  }
  let now = await half(png)
  const { width, height } = (await now.clone().toBuffer({ resolveWithObject: true })).info
  const strips = hidden(name).map((part) => part.map((at) => Math.round(at * height)))
  // On both photos: an agreed one taken before a part was hidden still shows it.
  const hide = async (photo) => (strips.length ? sharp(await photo.composite(strips.map(([top, end]) => ({ input: { create: { width, height: end - top, channels: 3, background: '#000' } }, left: 0, top }))).png().toBuffer()).removeAlpha() : photo)
  now = await hide(now)
  const { data, info } = await now.clone().raw().toBuffer({ resolveWithObject: true })
  const file = join(agreed, `${name}.webp`)
  if (process.env.ROOFTOP_IPHONE) { await recordPalette(); console.log(`     ${name}: another model, not compared`); return true }
  if (accept) { await recordPalette(); await now.clone().webp({ lossless: true, effort: 6 }).toFile(file); console.log(`ok   ${name}: agreed`); return true }
  if (!existsSync(file)) { await recordPalette(); return check(`${name}: has an agreed photo`, false, 'look at it, then --accept') }
  const was = await sharp(file).metadata()
  if (was.width !== info.width || was.height !== info.height) { await recordPalette(); return check(`${name}: same size of screen as the agreed photo`, false, `${was.width}x${was.height}, now ${info.width}x${info.height}`) }
  const old = await (await hide(sharp(file).removeAlpha())).raw().toBuffer({ resolveWithObject: true })
  let marked, moved = Infinity
  for (const drift of drifts(name)) {
    const seen = Buffer.from(data)
    let count = 0
    for (let i = 0; i < data.length; i += 3) {
      const row = Math.floor(i / 3 / info.width) / info.height
      const j = row >= LINES[0] && row < LINES[1] ? i + drift * info.width * 3 : i
      if (Math.max(Math.abs(data[i] - old.data[j]), Math.abs(data[i + 1] - old.data[j + 1]), Math.abs(data[i + 2] - old.data[j + 2])) <= 6) continue
      count += 1
      seen.set([255, 0, 128], i)
    }
    if (count < moved) { moved = count; marked = seen }
    if (moved / (info.width * info.height) <= SAME) break
  }
  const part = moved / (info.width * info.height)
  if (part > SAME && patience) return false
  await recordPalette()
  check(`${name}: as agreed`, part <= SAME, `${(part * 100).toFixed(3)} % of the screen differs`)
  if (part <= SAME) return true
  const raw = { raw: { width: info.width, height: info.height, channels: 3 } }
  const sides = await Promise.all([sharp(file).png().toBuffer(), now.clone().png().toBuffer(), sharp(marked, raw).png().toBuffer()])
  await sharp({ create: { width: info.width * 3 + 40, height: info.height, channels: 3, background: '#fff' } })
    .composite(sides.map((input, i) => ({ input, left: i * (info.width + 20), top: 0 }))).png().toFile(join(shots, `${name}-differs.png`))
}

// ---- what is on the screen: two friends, a conversation, Rooftop's server with a few lines

// Ports of their own, the same here and on the Mac: an account answers only to its own address.
const [desk, site] = phone === 'ios' ? [47331, 47341] : [47330, 47340]
// Friends in the browser come in by the phone's own door: a call's keys are made for one address, the same on both sides.
const front = `http://new.localhost:${desk}`
// ROOFTOP_MEDIA_TCP: the port this machine's firewall lets in, for a phone or a Mac elsewhere on the network.
// The sound goes straight to the media server, and a virtual phone is not this machine: it needs an address of the network.
const here = process.env.ROOFTOP_MEDIA_IP ?? Object.values(networkInterfaces()).flat().find((at) => at.family === 'IPv4' && !at.internal)?.address
await turn([desk])
const r = await startRooftop({ sitePort: site, front, apart: { ip: here, tcp: process.env.ROOFTOP_MEDIA_TCP } })
const relay = spawn('bun', [join(root, 'tests', 'phones-desk.ts'), String(desk), String(r.port), ...(process.argv.includes('--straight') ? [String(r.mediaPort)] : [])], { stdio: ['ignore', 'pipe', 'inherit'] })
let device
try {
  await new Promise((resolve) => relay.stdout.once('data', resolve))
  // Every line the page opens for a call is kept, to count what comes in through it.
  const keepLines = (context) => context.addInitScript(() => {
    // A headless browser has no screen to show: a wide one, all orange.
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 })
      const paint = canvas.getContext('2d')
      let frame = 0
      setInterval(() => { paint.fillStyle = '#ff8800'; paint.fillRect(0, 0, 1280, 720); paint.fillStyle = '#000'; paint.fillRect((frame += 9) % 1200, 0, 20, 20) }, 50)
      return canvas.captureStream(20)
    }
    const Line = window.RTCPeerConnection
    window.lines = []
    window.RTCPeerConnection = class extends Line { constructor(...args) { super(...args); window.lines.push(this) } }
  })
  /** Anna speaks, or falls silent: a voice made here, past the filters that would take a plain note for noise. False when
   * her microphone is not in the call yet: nobody was given the voice. */
  const speaks = (page, on) => page.evaluate(async (on) => {
    let [voice, given] = [null, false]
    if (on) {
      const audio = new AudioContext()
      const [out, loud, sway, depth] = [audio.createMediaStreamDestination(), audio.createGain(), audio.createOscillator(), audio.createGain()]
      loud.gain.value = 0.1; sway.frequency.value = 3; depth.gain.value = 0.08
      sway.connect(depth).connect(loud.gain); sway.start()
      for (const pitch of [180, 360, 540]) { const one = audio.createOscillator(); one.frequency.value = pitch; one.connect(loud); one.start() }
      loud.connect(out)
      await audio.resume()
      voice = out.stream.getAudioTracks()[0]
    }
    for (const line of window.lines) if (line.connectionState === 'connected') for (const one of line.getTransceivers()) if (one.sender.track?.kind === 'audio' || (window.told === one)) { window.told = one; await one.sender.replaceTrack(voice); given = true }
    return given
  }, on)
  /** What comes in: the packets, and the energy of the sound once decrypted (none when its keys are wrong). */
  const soundIn = (page) => page.evaluate(async () => {
    const all = { packets: 0, energy: 0 }
    for (const line of window.lines) for (const one of (await line.getStats()).values()) if (one.type === 'inbound-rtp' && one.kind === 'audio') { all.packets += one.packetsReceived; all.energy += one.totalAudioEnergy ?? 0 }
    return all
  })
  // One after the other: whoever comes first owns the server, and is drawn so.
  const [anna, theo, mia] = [await r.person('Anna', undefined, { context: keepLines }), await r.person('Theo'), await r.person('Mia')]
  const post = (path, body, cookie) => fetch(`${r.accounts.url}/account${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: r.accounts.url, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) })
  const { token } = await (await post('/auth/sign-in/email-otp', { email: EMAIL, otp: CODE })).json()
  const cookie = `rooftop.session_token=${token}`
  await post('', { lang: 'fr' }, cookie)
  await r.befriend(anna, mia)
  await r.befriend(theo, mia)
  const say = (one, text) => one.page.evaluate(([to, words]) => window.__rooftop.home.say(to, words), [one === mia ? anna.id : mia.id, text])
  await say(theo, 'On se retrouve ce soir ?'); await wait(1100)
  await say(anna, 'Salut Mia !'); await wait(1100)
  await say(mia, 'Coucou, tu joues ce soir ?'); await wait(1100)
  await say(anna, 'Oui, je lance le salon vers 21 h.')
  await r.openChat(anna, 'Lobby')
  for (const line of ['Bienvenue à tous', 'Le premier arrivé lance la musique']) { await anna.page.fill('#sayinput', line); await anna.page.keyboard.press('Enter'); await wait(1100) }
  const lobby = await anna.page.evaluate(() => window.__rooftop.net.channels.find((c) => c.kind === 'text')?.id)
  // A room with its own colour, and a message two of them reacted to: both show on a phone as they do here.
  await anna.page.evaluate((channel) => window.__rooftop.net.send({ t: 'roomcfg', channel, bg: '#1f6f5c' }), lobby)
  const last = await anna.page.evaluate(() => Number([...document.querySelectorAll('[data-message]')].at(-1).dataset.message))
  for (const [one, emoji] of [[anna, '🔥'], [mia, '🔥'], [anna, '🎉']]) await one.page.evaluate(([message, emoji]) => window.__rooftop.net.send({ t: 'react', message, emoji }), [last, emoji])
  await wait(1000)
  await mia.context.close()

  device = await (phone === 'ios' ? ios : android)(desk, site)

  // ---- the photos
  /** Taken once two in a row are the same: nothing is still arriving. */
  const settled = async () => {
    let last = await device.shot()
    for (let i = 0; i < 12; i += 1) { await wait(500); const next = await device.shot(); if (last.equals(next)) return next; last = next }
    return last
  }
  const photo = async (name, again) => {
    // A busy machine is slow to fill a screen, which then holds still half empty: another look before saying it differs.
    if (accept) await wait(4000)
    for (let patience = 3; patience >= 0; patience -= 1) {
      const png = await settled()
      writeFileSync(join(shots, `${name}.png`), png)
      if (await compare(name, png, patience) !== false) return
      await wait(3000)
      // The iPhone folds a large title away, or not, as a screen opens: opened once more. What really changed differs again.
      if (patience === 2 && phone === 'ios' && again) await again()
    }
  }
  if (wanted('sign-in')) {
    await device.signInPage()
    await wait(4000)
    await photo('sign-in')
  }
  await device.open(cookie)
  await wait(6000)
  const visit = async (name, where) => {
    if (!wanted(name)) return
    const open = async () => { await device.go(where); await wait(phone === 'ios' ? 5000 : 1500) }
    await open()
    await photo(name, open)
  }
  for (const tab of ['home', 'servers', 'messages', 'profile']) await visit(tab, tab)
  if (phone === 'ios') await visit('share', 'share')
  await visit('conversation', `dm:${anna.id}`)
  await visit('room', `room:${lobby}:http://hub.localhost:${desk}`)
  // The same room once whoever leads it gave it a picture and a banner: the phone hears of it by itself.
  if (wanted('servers-picture') || wanted('room-picture')) {
    await anna.page.evaluate(async (channel) => {
      const { net } = window.__rooftop
      const drawn = async (w, h) => {
        const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h })
        const ink = canvas.getContext('2d')
        ink.fillStyle = '#E4572E'; ink.fillRect(0, 0, w, h)
        ink.fillStyle = '#FFC914'; ink.fillRect(w / 4, h / 4, w / 2, h / 2)
        return (await net.upload(await new Promise((done) => canvas.toBlob(done, 'image/png')), w, h)).id
      }
      net.send({ t: 'roomcfg', channel, image: await drawn(256, 256), banner: await drawn(1200, 300) })
    }, lobby)
    if (!await until(() => anna.page.evaluate((id) => { const room = window.__rooftop.net.channels.find((c) => c.id === id); return !!room?.image && !!room?.banner }, lobby))) throw new Error('the room did not take its picture')
    await visit('servers-picture', 'servers')
    await visit('room-picture', `room:${lobby}:http://hub.localhost:${desk}`)
  }
  // The light theme, where it shows most.
  await device.light()
  await visit('conversation-light', `dm:${anna.id}`)
  await visit('messages-light', 'messages')
  await device.dark()
  // Started where there is no network (a tunnel): still signed in, never the sign-in page.
  if (device.cut && wanted('no-network')) {
    const open = async () => { await device.cut(); await wait(5000) }
    await open()
    await photo('no-network', open)
  }
  // A call to Anna, who answers: the keys are agreed on both sides, and the phone's sound reaches her.
  if (wanted('call')) {
    await device.call(anna.id)
    await anna.page.click('#ringcard .answer', { timeout: 15_000 })
    const keys = () => anna.page.evaluate(() => { const { status, verifiedMembers } = window.__rooftop.voice.e2ee; return `${status}, ${verifiedMembers.length} people` })
    const agreed = await until(async () => await keys() === 'active, 2 people', 25_000)
    check('call: encrypted for the two of them', agreed, await keys())
    // The keys are agreed before her microphone is in: on a busy machine she spoke to nobody, and the phone was said deaf.
    const spoke = await until(() => speaks(anna.page, true), 15_000)
    check('call: its friend speaks', spoke, spoke ? '' : 'her microphone never came into the call')
    const before = await soundIn(anna.page)
    await wait(4000)
    const after = await soundIn(anna.page)
    check('call: the sound of the phone comes in', after.packets > before.packets, `${before.packets} then ${after.packets} packets`)
    // The emulator's microphone is silent: there, only the packets speak.
    const energy = after.energy - before.energy
    if (phone === 'ios' || real) check('call: and it can be heard', energy > 0, `energy ${energy.toExponential(1)}`)
    const heard = await until(async () => { const peak = await device.heard(); return peak > 300 && peak }, 8000) || await device.heard()
    // Her voice stays far from the ceiling: a sound that hits it is noise, not her.
    check('call: the phone hears its friend', heard > 300 && heard < 30_000, `loudest ${heard} of 32768`)
    // The picture of a call that failed is never the one to keep. Before the restarts: after a crash, whoever comes back first is first.
    if (!real && !(accept && failures.length)) { await speaks(anna.page, false); await wait(1500); await photo('call') }
    // Whatever restarts, each one hears the other again by themselves. A silence first: what is heard after is new.
    const lives = async (what, restart, within) => {
      await speaks(anna.page, false)
      const hushed = await until(async () => await device.heard() < 100, 10_000)
      await restart()
      const from = Date.now()
      let last = 0
      const back = await until(async () => {
        if (await keys() !== 'active, 2 people') return false
        await speaks(anna.page, true)
        const { packets } = await soundIn(anna.page)
        const comes = packets > last && last > 0
        last = packets
        return comes && await device.heard() > 300
      }, within)
      check(`call: ${what}, each one hears the other again`, hushed && back, back ? `${((Date.now() - from) / 1000).toFixed(1)} s` : `${await keys()}, loudest ${await device.heard()}`)
    }
    await lives('the server is updated', () => r.restartServer(), 20_000)
    await lives('the server crashes', () => r.restartServer({ down: 4000, signal: 'SIGKILL' }), 30_000)
    await lives('the media server restarts', () => r.restartMedia(), 45_000)
    await speaks(anna.page, false)
    // The phone shows its screen: the friend sees it, still or moving, turned or not, until it stops.
    if (device.share && !real) {
      const seen = () => anna.page.evaluate(async () => {
        const all = { width: 0, height: 0, frames: 0, codec: '', live: false }
        for (const line of window.lines) {
          if (line.connectionState !== 'connected') continue
          const stats = await line.getStats()
          for (const one of stats.values()) if (one.type === 'inbound-rtp' && one.kind === 'video' && one.framesDecoded > all.frames) Object.assign(all, { width: one.frameWidth, height: one.frameHeight, frames: one.framesDecoded, codec: stats.get(one.codecId)?.mimeType ?? '', live: true })
        }
        return all
      })
      await device.share()
      await until(async () => {
        if (await anna.page.$('.watch.active, .tile video')) return true
        const watch = await anna.page.$('.callstrip-watch[data-watch], .watch[data-watch]:not(.active), .screen-join, [data-feature="stream.watch"]')
        if (!watch) return false
        await watch.click().catch(() => undefined)
        return Boolean(await anna.page.waitForSelector('.watch.active, .tile video', { timeout: 1500 }).catch(() => null))
      }, 20_000)
      const first = await until(async () => { const one = await seen(); return one.frames > 0 && one }, 20_000)
      check('share: the friend sees the screen', !!first, JSON.stringify(first || await seen()))
      check('share: upright, as the phone is held', first && first.height > first.width)
      check('share: Android knows the call shows the screen', /isForeground=true[^]*types=0x0*a2/i.test(await device.services()), /types=\S+/.exec(await device.services())?.[0])
      writeFileSync(join(shots, 'share-seen.png'), await anna.page.screenshot())
      const still = await seen(); await wait(5000); const later = await seen()
      check('share: a still screen goes on being sent', later.frames - still.frames >= 3, `${later.frames - still.frames} pictures in 5 s`)
      await device.turn(true)
      const turned = await until(async () => { const one = await seen(); return one.width > one.height && one }, 10_000)
      check('share: it turns with the phone', !!turned, JSON.stringify(turned || await seen()))
      await device.turn(false)
      await until(async () => { const one = await seen(); return one.height > one.width }, 10_000)
      const quiet = await seen(); const from = Date.now(); await device.move(); const moved = await seen()
      check('share: a moving screen moves there too', moved.frames - quiet.frames > 20, `${moved.frames - quiet.frames} pictures in ${((Date.now() - from) / 1000).toFixed(1)} s`)
      // The media server goes away and comes back: the call opens again by itself, and the screen with it, without asking.
      const again = r.restartMedia()
      const cut = await until(async () => !(await seen()).live, 40_000)
      check('share: the sound server is really gone', !!cut)
      await again
      const back = await until(async () => { const one = await seen(); return await keys() === 'active, 2 people' && one.live && one.frames > 2 && one }, 60_000)
      check('share: after a cut the screen comes back by itself', !!back, JSON.stringify(back || await seen()))
      await device.stopFromShade()
      const gone = await until(() => anna.page.evaluate(() => ![...window.__rooftop.home.calls.values()].flat().some((one) => one.screen)), 8000)
      const end = await seen(); await wait(3000)
      check('share: it stops, from the notification', !!gone && (await seen()).frames <= end.frames + 1)
      check('share: and the call goes on', await keys() === 'active, 2 people' && !/types=0x0*a2/i.test(await device.services()), await keys())
    }
    // Her screen, opened in full on a phone held upright: it lies down and takes the whole length.
    if (phone === 'ios') {
      await anna.page.evaluate(() => { void window.__rooftop.voice.share() })
      let seen = ''
      const lies = await until(async () => {
        const { data, info } = await sharp(await device.shot()).removeAlpha().raw().toBuffer({ resolveWithObject: true })
        const orange = (y) => { const i = (Math.round(info.height * y) * info.width + (info.width >> 1)) * 3; return data[i] > 180 && data[i + 1] > 80 && data[i + 1] < 190 && data[i + 2] < 90 }
        seen = [0.2, 0.5, 0.8].map(orange).join(', ')
        return seen === 'true, true, true'
      }, 20_000)
      writeFileSync(join(shots, 'stream.png'), await device.shot())
      check('call: a wide screen shared lies down in full', lies, seen)
      // Closed in the middle of it, the app opens upright again. The phone would stay lying down for the next run too.
      await device.go('home')
      const upright = await until(async () => { const { width, height } = await sharp(await device.shot()).metadata(); return height > width }, 15_000)
      check('call: closed during it, the app opens upright again', upright)
    }
  }

  // The colours, as shared/design/tokens.json says them.
  const { color } = JSON.parse(readFileSync(join(root, 'shared', 'design', 'tokens.json'), 'utf8'))
  if (!only) for (const [theme, seen] of Object.entries(worn)) {
    const all = [...seen.values()].reduce((a, b) => a + b, 0)
    const share = (hex) => (seen.get(Number.parseInt(hex.slice(1), 16)) ?? 0) / all
    check(`${theme}: the ground is the shared one`, Math.max(...seen.values()) / all === share(color[theme].s0), `${color[theme].s0}: ${(share(color[theme].s0) * 100).toFixed(1)} %`)
    for (const name of ['s1', 't1', 'accent']) check(`${theme}: ${name} is on the screens, exact`, share(color[theme][name]) > 0.0002, `${color[theme][name]}: ${(share(color[theme][name]) * 100).toFixed(3)} %`)
  }
} catch (error) {
  check('stopped', false, String(error?.stack ?? error).slice(0, 900))
  // What was on the screen then says more than the line it stopped at. Never the screen of someone's own phone.
  if (!real) try { writeFileSync(join(shots, 'stopped.png'), await device.shot()) } catch { /* no phone to photograph */ }
} finally {
  try { await device?.close() } catch { /* the rest still */ }
  relay.kill()
  await r.close()
}
console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
