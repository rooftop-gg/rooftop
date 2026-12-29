/**
 * The sounds of Rooftop: warm smoked glass, felt haptics and mellow Rhodes chimes (modern obsidian-violet DA).
 *
 *   bun tools/make-sounds.ts draw --keys FILE --takes DIR [--only join,leave] [--count 3]   one call per take; a take on disk is not paid twice
 *   bun tools/make-sounds.ts pick --takes DIR join=2 leave=1 ...                            shortens, levels, and writes what ships
 */
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const STYLE = 'Minimal modern voice app UI sound effect, Apple and PlayStation dark-mode aesthetic, warm matte tactile click and soft smoked-glass Rhodes tone, studio close and dry, isolated, no background noise, no music, no voice.'
const SOUNDS: Record<string, { prompt: string; ask: number; keep: number; peak: number }> = {
  join: { prompt: 'Classic real house front-door doorbell ding-dong chime: two clear warm musical brass chime bar strikes, high note ding followed 250ms later by lower major-third note dong, inside a cozy home wooden chime box. Clean crisp mechanical strike, warm natural short decay under one second, close-miked isolated studio foley, completely dry, no background noise, no footsteps, no buzzer, no music, no voice.', ask: 1.2, keep: 1.05, peak: -4.5 },
  leave: { prompt: 'Someone leaves: a low soft falling whoosh of dying embers, ending on a muted stone thud. Dark fantasy game interface sound, close and dry, no music, no voice.', ask: 1, keep: 0.85, peak: -7 },
  enter: { prompt: 'Classic real house front-door doorbell ding-dong chime: two clear warm musical brass chime bar strikes, high note ding followed 250ms later by lower major-third note dong, inside a cozy home wooden chime box. Clean crisp mechanical strike, warm natural short decay under one second, close-miked isolated studio foley, completely dry, no background noise, no footsteps, no buzzer, no music, no voice.', ask: 1.2, keep: 1.05, peak: -4.5 },
  out: { prompt: 'Someone leaves: a low soft falling whoosh of dying embers, ending on a muted stone thud. Dark fantasy game interface sound, close and dry, no music, no voice.', ask: 1, keep: 0.85, peak: -7 },
  mute: { prompt: `Microphone muted toggle: one super tight dry matte-rubber tactile click with a tiny soft downward muted blip, very short. ${STYLE}`, ask: 0.5, keep: 0.18, peak: -8 },
  unmute: { prompt: `Microphone unmuted toggle: one super tight dry matte-rubber tactile click with a tiny bright upward clean pop, very short. ${STYLE}`, ask: 0.5, keep: 0.20, peak: -8.5 },
  tick: { prompt: `Subtle minimal UI button tap: one ultra-short crisp soft matte-glass micro click, barely there. ${STYLE}`, ask: 0.5, keep: 0.08, peak: -12.5 },
  /** A friend writes to you: the one heard most, so the one to know at once, crisp and distinct. */
  message: { prompt: `New direct message notification: two distinct crisp warm rising soft glass-kalimba notes a tenth of a second apart, friendly, modern and unmistakable. ${STYLE}`, ask: 0.7, keep: 0.48, peak: -7.5 },
  /** Your name in a room: sharper than a message, as a ping is. */
  mention: { prompt: `Someone mentioned your username: one crisp sparkling bright high modern chime ping with a clean soft shimmer, clear without being harsh. ${STYLE}`, ask: 0.6, keep: 0.45, peak: -6.8 },
  /** A friend comes online, as MSN, Steam and Battle.net say it. */
  online: { prompt: `Friend came online notification: three warm uplifting rising soft Rhodes electric-piano bell notes in quick succession, cozy, modern and welcoming. ${STYLE}`, ask: 0.9, keep: 0.75, peak: -8 },
  /** At a private room's door: heard inside, and by who knocks. */
  knock: { prompt: `Three quick crisp friendly knuckle knocks on a warm modern solid wood studio door, close-miked, dry, clean, minimal, no reverb, no voice. ${STYLE}`, ask: 0.9, keep: 0.72, peak: -6.8 },
  /** A line in the room one is in, while one looks elsewhere: barely there. */
  chat: { prompt: `Subtle chat message pop: one single tiny soft warm water-drop glass bubble pop, minimal and very short. ${STYLE}`, ask: 0.5, keep: 0.22, peak: -11 },
  deafen: { prompt: `Headphones deafened sound: two quick soft low muted thumps stepping downward, like active noise cancellation turning on smoothly. ${STYLE}`, ask: 0.6, keep: 0.30, peak: -8 },
  undeafen: { prompt: `Headphones undeafened sound: two quick clean soft warm rising glass-marimba pop tones stepping upward, crisp and welcoming, smooth with zero noise. ${STYLE}`, ask: 0.6, keep: 0.32, peak: -8.5 },
  pttOn: { prompt: `Push to talk key pressed: one ultra-short soft low matte silicone switch tap, subtle and tactile. ${STYLE}`, ask: 0.5, keep: 0.09, peak: -11.5 },
  pttOff: { prompt: `Push to talk key released: one ultra-short lighter matte silicone switch release tick, softer than press. ${STYLE}`, ask: 0.5, keep: 0.075, peak: -13 },
  moved: { prompt: `Moved to another voice room: a quick silky soft air whoosh transitioning into one warm modern rising glass chime. ${STYLE}`, ask: 0.7, keep: 0.55, peak: -8.5 },
  cut: { prompt: `Connection lost alert: two soft descending muted electronic Rhodes notes powering down gently, clear warning without harsh buzzer. ${STYLE}`, ask: 0.7, keep: 0.55, peak: -7.5 },
  back: { prompt: `Connection restored alert: two warm rising soft electronic Rhodes notes blooming cleanly back online, reassuring. ${STYLE}`, ask: 0.7, keep: 0.52, peak: -8.5 },
  shareOn: { prompt: `Screen share live started: a crisp soft camera-shutter air bloom rising into a bright modern two-note glass chime. ${STYLE}`, ask: 0.7, keep: 0.55, peak: -8.5 },
  shareOff: { prompt: `Screen share stopped: a soft smooth falling two-note muted glass chime ending cleanly. ${STYLE}`, ask: 0.6, keep: 0.44, peak: -8.5 },
  wizz: { prompt: `Playful screen nudge alert: two quick crisp modern smartphone haptic vibration buzzes with a bouncy bright pop, fun and attention-grabbing. ${STYLE}`, ask: 0.8, keep: 0.68, peak: -6.5 },
  /** A friend calls you: played again and again until it is answered, so warm, never harsh. */
  ring: { prompt: `Modern incoming voice call ringtone: a warm cozy four-note melodic electric piano and vibraphone phrase, rising gently then resolving, inviting and never harsh, followed by silence. ${STYLE}`, ask: 2, keep: 2, peak: -7.5 },
  /** Your call waiting for an answer: quieter than a ring, the way a phone line purrs. */
  calling: { prompt: `Outgoing call waiting tone: one soft low warm mellow breathing synth-pad pulse gently fading into silence, calm and minimal. ${STYLE}`, ask: 2, keep: 2, peak: -11.5 },
  /** A call over. */
  hangup: { prompt: `Voice call ended: two soft gentle descending warm glass-marimba notes closing cleanly. ${STYLE}`, ask: 0.7, keep: 0.52, peak: -8.5 },
  /** Moderation sanctions: iconic sniper shot for kick, accelerating C4 bomb countdown + explosion for ban. */
  kick: { prompt: 'One single iconic high-caliber bolt-action sniper rifle gunshot: razor-sharp supersonic crack and thunderous punchy rifle muzzle blast with a brief crisp echoing tail fading cleanly to silence, classic competitive FPS sniper shot. Clean isolated game sound effect, instant shot on beat one, no background noise, no footsteps, no reload chatter, no music, no voice.', ask: 1.5, keep: 1.25, peak: -3.0 },
  ban: { prompt: 'Classic video game C4 time bomb about to explode: rapid urgent accelerating high-pitched electronic countdown beeps speeding up quickly over one second immediately followed by a massive punchy deep cinematic bomb explosion boom decaying cleanly to silence. Crisp isolated game sound effect, punchy low-end impact, no background noise, no sirens, no voice, no music.', ask: 2.8, keep: 2.55, peak: -2.5 },
}

/** The soundbox everyone starts with: meant to be fun, the sounds a group of players reaches for. Kept whole, a little louder. */
const FUN = 'Short, punchy, clean, isolated, no music bed.'
const BOX: Record<string, { prompt: string; ask: number; keep: number; peak: number }> = {
  airhorn: { prompt: `A loud party air horn blasting three quick times, the celebration air horn of gaming streams. ${FUN}`, ask: 2, keep: 2, peak: -3 },
  rimshot: { prompt: `Ba dum tss: a drummer's joke punchline, two snare hits then a crash cymbal. ${FUN}`, ask: 1.5, keep: 1.5, peak: -3 },
  crickets: { prompt: `Awkward silence: crickets chirping alone in a quiet night. ${FUN}`, ask: 2.5, keep: 2.5, peak: -6 },
  applause: { prompt: `A small enthusiastic crowd cheering, whistling and applauding. ${FUN}`, ask: 2.5, keep: 2.5, peak: -4 },
  trombone: { prompt: `Sad trombone: wah wah wah waaah, the classic failure sound, comedic. ${FUN}`, ask: 2.5, keep: 2.5, peak: -3 },
  levelup: { prompt: `Retro 8-bit video game level up jingle, a bright fast rising arpeggio ending on a chime. ${FUN}`, ask: 1.5, keep: 1.5, peak: -4 },
  boo: { prompt: `A stadium crowd booing loudly and briefly. ${FUN}`, ask: 2, keep: 2, peak: -4 },
  laugh: { prompt: `A sitcom studio audience bursting into loud laughter. ${FUN}`, ask: 2.5, keep: 2.5, peak: -4 },
}
for (const [name, sound] of Object.entries(BOX)) SOUNDS[name] = sound

const words = process.argv.slice(2)
const flag = (name: string): string | undefined => { const at = words.indexOf(`--${name}`); return at < 0 ? undefined : words[at + 1] }
const takes = flag('takes')
if (!takes) throw new Error('--takes DIR')
mkdirSync(takes, { recursive: true })

if (words[0] === 'draw') {
  const keys = readFileSync(flag('keys') ?? '', 'utf8').match(/ELEVENLABS_API_KEY=["']?([^"'\s]+)/)?.[1]
  if (!keys) throw new Error('no key in --keys')
  const only = flag('only')?.split(',')
  const count = Number(flag('count') ?? 3)
  const asked = Object.entries(SOUNDS).filter(([name]) => !only || only.includes(name)).flatMap(([name, sound]) => Array.from({ length: count }, (_, take) => ({ name, sound, file: join(takes, `${name}-${take + 1}.mp3`) }))).filter((one) => !existsSync(one.file))
  const draw = async (): Promise<void> => {
    for (let one = asked.shift(); one; one = asked.shift()) {
      const answer = await fetch('https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128', {
        method: 'POST',
        headers: { 'xi-api-key': keys, 'content-type': 'application/json' },
        body: JSON.stringify({ text: one.sound.prompt, duration_seconds: one.sound.ask, prompt_influence: 0.6, model_id: 'eleven_text_to_sound_v3' }),
      })
      if (!answer.ok) { console.error(`${one.name}: ${answer.status} ${(await answer.text()).slice(0, 200)}`); continue }
      writeFileSync(one.file, new Uint8Array(await answer.arrayBuffer()))
      console.log(one.file)
    }
  }
  await Promise.all([draw(), draw(), draw(), draw()])
} else if (words[0] === 'pick') {
  const out = new URL('../clients/web/runtime/sounds/', import.meta.url).pathname
  mkdirSync(join(out, 'box'), { recursive: true })
  for (const word of words.slice(1).filter((one) => /^\w+=\d+$/.test(one))) {
    const [name = '', take = ''] = word.split('=')
    const sound = SOUNDS[name]
    if (!sound) throw new Error(`no sound ${name}`)
    const boxed = name in BOX
    const fade = Math.min(0.10, sound.keep / 2.5)
    // From its first real moment, as long as it should be, ending on nothing: a press answers at once.
    const shape = `highpass=f=55,silenceremove=start_periods=1:start_threshold=-45dB,atrim=0:${sound.keep},afade=t=out:st=${(sound.keep - fade).toFixed(4)}:d=${fade.toFixed(4)},highshelf=f=7000:g=-1.2`
    const heard = spawnSync('ffmpeg', ['-v', 'info', '-i', join(takes, `${name}-${take}.mp3`), '-af', `${shape},volumedetect`, '-f', 'null', '-'], { encoding: 'utf8' }).stderr
    const top = Number(heard.match(/max_volume: (-?[\d.]+) dB/)?.[1] ?? 0)
    // The soundbox's are levelled by how loud they sound, not by their peak: crickets and an air horn land at the same loudness.
    const level = boxed ? 'loudnorm=I=-16:TP=-1.5:LRA=11' : `volume=${sound.peak - top}dB`
    const made = spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', join(takes, `${name}-${take}.mp3`), '-af', `${shape},${level}`,
      '-ac', '1', '-ar', '44100', '-b:a', boxed ? '96k' : '96k', join(out, boxed ? `box/${name}.mp3` : `${name}.mp3`)], { stdio: 'inherit' })
    if (made.status !== 0) throw new Error(`${name} did not come out`)
  }
} else throw new Error('draw or pick')
