// A sound system apart, with no hardware, for a test that plugs and unplugs microphones for real (Linux with PipeWire):
// the machine's own sound, its headset and its microphone are neither seen nor touched. A voice talks in each microphone.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const RATE = 48_000
const has = (name) => { try { execFileSync('sh', ['-c', `command -v ${name}`], { stdio: 'ignore' }); return true } catch { return false } }

/** Twelve seconds of vowels in syllables, made up: the noise suppression takes it for speech and lets it through. */
function voice() {
  const vowels = [[700, 1220, 2600], [400, 2000, 2550], [300, 870, 2240], [530, 1840, 2480], [570, 840, 2410]]
  const sound = new Float32Array(RATE * 12)
  const memory = [[0, 0], [0, 0], [0, 0]]
  let phase = 0
  let peak = 0
  for (let i = 0; i < sound.length; i += 1) {
    const at = i / RATE
    const syllable = Math.floor(at * 4)
    phase += (125 + 18 * Math.sin(at * 2.1) + 10 * Math.sin(syllable * 1.7)) / RATE
    const pulse = phase >= 1 ? 1 : 0
    phase %= 1
    let sum = 0
    vowels[(syllable * 3) % 5].forEach((hz, k) => {
      const r = Math.exp(-Math.PI * (70 + 40 * k) / RATE)
      const [one, two] = memory[k]
      const next = pulse + 2 * r * Math.cos(2 * Math.PI * hz / RATE) * one - r * r * two
      memory[k] = [next, one]
      sum += next / (k + 1)
    })
    sound[i] = sum * Math.max(0, Math.sin(Math.PI * Math.min(1, (at * 4 - syllable) * 1.15))) ** 0.6
    peak = Math.max(peak, Math.abs(sound[i]))
  }
  return Buffer.from(Int16Array.from(sound, (x) => x / peak * 20_000).buffer)
}

/** Null when this machine cannot: not Linux, or without PipeWire. Browsers started afterwards hear this system only. */
export async function startSoundSystem() {
  if (process.platform !== 'linux' || !['pipewire', 'pipewire-pulse', 'wireplumber', 'pactl', 'pacat'].every(has)) return null
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-sound-'))
  const rules = join(dir, 'config', 'wireplumber', 'wireplumber.conf.d')
  for (const one of [join(dir, 'run'), rules, join(dir, 'state')]) mkdirSync(one, { recursive: true, mode: 0o700 })
  writeFileSync(join(rules, 'apart.conf'), 'wireplumber.profiles = { main = { hardware.audio = disabled, hardware.bluetooth = disabled, hardware.video-capture = disabled, support.reserve-device = disabled, support.portal-permissionstore = disabled, support.logind = disabled } }\n')
  writeFileSync(join(dir, 'voice.raw'), voice())
  const nobody = `unix:path=${join(dir, 'nobody')}`
  const env = { ...process.env, XDG_RUNTIME_DIR: join(dir, 'run'), PIPEWIRE_RUNTIME_DIR: join(dir, 'run'), XDG_CONFIG_HOME: join(dir, 'config'), XDG_STATE_HOME: join(dir, 'state'), DBUS_SESSION_BUS_ADDRESS: nobody, DBUS_SYSTEM_BUS_ADDRESS: nobody, PULSE_SERVER: `unix:${join(dir, 'run', 'pulse', 'native')}` }
  const running = []
  const run = (name, ...args) => { const one = spawn(name, args, { env, stdio: 'ignore', detached: true }); running.push(one); return one }
  const kill = (one) => { try { process.kill(-one.pid, 'SIGKILL') } catch { /* gone already */ } }
  const close = () => { for (const one of running.splice(0)) kill(one); rmSync(dir, { recursive: true, force: true }) }
  process.on('exit', close)
  // Stopped from outside, nothing of it stays running.
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(1))
  const ask = (...args) => execFileSync('pactl', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  run('pipewire')
  await new Promise((done) => setTimeout(done, 300))
  run('wireplumber')
  run('pipewire-pulse')
  const end = Date.now() + 8000
  for (;;) {
    try { ask('info'); break } catch { if (Date.now() > end) throw new Error('the sound system apart does not answer') }
    await new Promise((done) => setTimeout(done, 100))
  }
  // What a browser started from here reads: this system, never the machine's.
  process.env.PULSE_SERVER = env.PULSE_SERVER
  process.env.PIPEWIRE_RUNTIME_DIR = env.PIPEWIRE_RUNTIME_DIR
  let count = 0
  return {
    /** A microphone plugged in, someone talking in it; gives back what unplugs it. */
    plug(label) {
      const name = `mic${count += 1}`
      const cable = ask('load-module', 'module-null-sink', `sink_name=cable_${name}`, 'channels=1', `sink_properties=device.description=Cable_${name}`)
      const mic = ask('load-module', 'module-remap-source', `master=cable_${name}.monitor`, `source_name=${name}`, `source_properties=device.description=${label}`)
      const talking = run('sh', '-c', `while :; do cat "${join(dir, 'voice.raw')}"; done | pacat --playback -d cable_${name} --format=s16le --rate=${RATE} --channels=1`)
      return () => { ask('unload-module', mic); kill(talking); ask('unload-module', cable) }
    },
    close,
  }
}
